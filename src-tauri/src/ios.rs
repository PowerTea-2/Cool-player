//! What iOS asks of a music player: an audio session that plays with the
//! ringer off and the screen locked, pausing for calls and unplugged
//! headphones, and the track on the lock screen with working buttons.

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2::{msg_send, AnyThread, MainThreadMarker};
use objc2_avf_audio::{
    AVAudioSession, AVAudioSessionCategoryPlayback, AVAudioSessionInterruptionNotification, AVAudioSessionInterruptionOptionKey,
    AVAudioSessionInterruptionTypeKey, AVAudioSessionMediaServicesWereResetNotification, AVAudioSessionRouteChangeNotification,
    AVAudioSessionRouteChangeReasonKey,
};
use objc2_core_foundation::CGSize;
use objc2_foundation::{NSData, NSMutableDictionary, NSNotification, NSNotificationCenter, NSNumber, NSString};
use objc2_media_player::{
    MPChangePlaybackPositionCommandEvent, MPMediaItemArtwork, MPMediaItemPropertyAlbumTitle, MPMediaItemPropertyArtist,
    MPMediaItemPropertyArtwork, MPMediaItemPropertyPlaybackDuration, MPMediaItemPropertyTitle, MPNowPlayingInfoCenter,
    MPNowPlayingInfoPropertyElapsedPlaybackTime, MPNowPlayingInfoPropertyPlaybackRate, MPRemoteCommand, MPRemoteCommandCenter,
    MPRemoteCommandEvent, MPRemoteCommandHandlerStatus,
};
use objc2_ui_kit::{UIApplication, UIImage};
use std::ptr::NonNull;
use std::sync::Arc;

/// Takes the audio output for playback: heard with the ringer switched
/// off, and on in the background.
pub fn activate_session() {
    unsafe {
        let session = AVAudioSession::sharedInstance();
        if let Some(category) = AVAudioSessionCategoryPlayback {
            if let Err(e) = session.setCategory_error(category) {
                crate::log!("[audio] session category: {}", e.localizedDescription());
            }
        }
        if let Err(e) = session.setActive_error(true) {
            crate::log!("[audio] couldn't activate the session: {}", e.localizedDescription());
        }
    }
}

/// Readies the output for a file at `rate`. The hardware follows when it
/// can (a USB DAC usually does), which spares a resample.
pub fn prepare_output(rate: u32) {
    unsafe {
        let _ = AVAudioSession::sharedInstance().setPreferredSampleRate_error(rate as f64);
    }
    activate_session();
}

/// Something outside the app that playback has to answer to.
#[derive(Clone, Copy, Debug)]
pub enum Event {
    Play,
    Pause,
    Toggle,
    Next,
    Previous,
    Seek(f64),
    /// A call, an alarm or another player took the output.
    Interrupted,
    /// The system's audio service restarted.
    Reset,
}

type Handler = Arc<dyn Fn(Event) + Send + Sync>;

/// The number under `key` in a notification's userInfo.
fn info_number(note: &NSNotification, key: Option<&NSString>) -> Option<usize> {
    let info = note.userInfo()?;
    let value = info.objectForKey(key?)?;
    Some(value.downcast_ref::<NSNumber>()?.as_usize())
}

/// Sends lock-screen buttons, headset buttons, interruptions and route
/// changes to `handler`, for as long as the app runs.
pub fn listen(handler: impl Fn(Event) + Send + Sync + 'static) {
    let handler: Handler = Arc::new(handler);
    unsafe {
        let h = handler.clone();
        observe(AVAudioSessionInterruptionNotification, move |note| {
            const BEGAN: usize = 1;
            const SHOULD_RESUME: usize = 1;
            if info_number(note, AVAudioSessionInterruptionTypeKey) == Some(BEGAN) {
                h(Event::Interrupted);
            } else if info_number(note, AVAudioSessionInterruptionOptionKey).is_some_and(|o| o & SHOULD_RESUME != 0) {
                h(Event::Play);
            }
        });
        let h = handler.clone();
        observe(AVAudioSessionRouteChangeNotification, move |note| {
            // The headphones or speaker it played through went away: pause
            // rather than carry on out loud.
            const OLD_DEVICE_UNAVAILABLE: usize = 2;
            if info_number(note, AVAudioSessionRouteChangeReasonKey) == Some(OLD_DEVICE_UNAVAILABLE) {
                h(Event::Pause);
            }
        });
        let h = handler.clone();
        observe(AVAudioSessionMediaServicesWereResetNotification, move |_| h(Event::Reset));

        let center = MPRemoteCommandCenter::sharedCommandCenter();
        command(&center.playCommand(), &handler, |_| Some(Event::Play));
        command(&center.pauseCommand(), &handler, |_| Some(Event::Pause));
        command(&center.togglePlayPauseCommand(), &handler, |_| Some(Event::Toggle));
        command(&center.nextTrackCommand(), &handler, |_| Some(Event::Next));
        command(&center.previousTrackCommand(), &handler, |_| Some(Event::Previous));
        command(&center.changePlaybackPositionCommand(), &handler, |event| {
            let event = event.downcast_ref::<MPChangePlaybackPositionCommandEvent>()?;
            Some(Event::Seek(event.positionTime()))
        });
    }
}

unsafe fn observe(name: Option<&NSString>, f: impl Fn(&NSNotification) + 'static) {
    let block = RcBlock::new(move |note: NonNull<NSNotification>| f(note.as_ref()));
    let token = NSNotificationCenter::defaultCenter().addObserverForName_object_queue_usingBlock(name, None, None, &block);
    // Observing ends when the token is dropped; it never should.
    std::mem::forget(token);
}

unsafe fn command(command: &MPRemoteCommand, handler: &Handler, event: fn(&MPRemoteCommandEvent) -> Option<Event>) {
    let handler = handler.clone();
    let block = RcBlock::new(move |e: NonNull<MPRemoteCommandEvent>| match event(e.as_ref()) {
        Some(event) => {
            handler(event);
            MPRemoteCommandHandlerStatus::Success
        }
        None => MPRemoteCommandHandlerStatus::CommandFailed,
    });
    command.setEnabled(true);
    std::mem::forget(command.addTargetWithHandler(&block));
}

/// What the lock screen and Control Center show.
pub struct NowPlaying<'a> {
    pub title: &'a str,
    pub artist: &'a str,
    pub album: &'a str,
    pub duration: f64,
    pub position: f64,
    pub playing: bool,
}

/// A cover made ready for the lock screen. Kept by the caller, so that a
/// new position doesn't decode it again.
pub struct Artwork(Retained<MPMediaItemArtwork>);

impl Artwork {
    /// `data` is an image file, as embedded in the track.
    pub fn new(data: &[u8]) -> Option<Self> {
        let image = UIImage::imageWithData(&NSData::with_bytes(data))?;
        let size = unsafe { image.size() };
        let handler = RcBlock::new(move |_: CGSize| NonNull::from(&*image));
        // By hand: objc2-media-player only binds the macOS (NSImage) form.
        let art = unsafe { msg_send![MPMediaItemArtwork::alloc(), initWithBoundsSize: size, requestHandler: &*handler] };
        Some(Self(art))
    }
}

pub fn set_now_playing(now: &NowPlaying, art: Option<&Artwork>) {
    unsafe {
        let info = NSMutableDictionary::<NSString, AnyObject>::new();
        info.insert(MPMediaItemPropertyTitle, &NSString::from_str(now.title));
        info.insert(MPMediaItemPropertyArtist, &NSString::from_str(now.artist));
        info.insert(MPMediaItemPropertyAlbumTitle, &NSString::from_str(now.album));
        info.insert(MPMediaItemPropertyPlaybackDuration, &NSNumber::new_f64(now.duration));
        info.insert(MPNowPlayingInfoPropertyElapsedPlaybackTime, &NSNumber::new_f64(now.position));
        info.insert(MPNowPlayingInfoPropertyPlaybackRate, &NSNumber::new_f64(if now.playing { 1.0 } else { 0.0 }));
        if let Some(art) = art {
            info.insert(MPMediaItemPropertyArtwork, &art.0);
        }
        MPNowPlayingInfoCenter::defaultCenter().setNowPlayingInfo(Some(&info));
    }
}

/// Keeps the screen from dimming and locking. Main thread only.
pub fn keep_screen_on(on: bool) {
    if let Some(mtm) = MainThreadMarker::new() {
        UIApplication::sharedApplication(mtm).setIdleTimerDisabled(on);
    }
}
