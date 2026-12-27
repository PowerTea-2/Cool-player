//! Headless smoke test for the bit-perfect/gapless audio engine.
//! No Tauri window, no frontend — just the engine.
//!
//! Usage:
//!   cargo run --example gapless_test -- track1.flac
//!   cargo run --example gapless_test -- track1.flac track2.flac
//!
//! With two tracks, queues the second immediately. If it's the same
//! sample rate/channel count as track1, the engine holds it ready and
//! performs a true sample-accurate handoff the instant track1 ends — no
//! fade, no gap. If the format differs, it can't be sample-accurate across
//! a device reopen, so you'll hear a small reopen gap instead — that's
//! honest behavior, not a bug (see audio.rs's queue_next).
//!
//! Watch the fidelity line: ExclusiveBitPerfect means the OS granted raw/
//! exclusive device access (rare with PipeWire/PulseAudio/WASAPI shared
//! mode running); BestEffort means the normal shared path, which is fine
//! and expected most of the time.
//!
//! Runs until you Ctrl+C — it doesn't stop on its own once playback ends.

use ethereal_player_lib::audio::{AudioCommand, PlayerHandle};
use ethereal_player_lib::fidelity::FidelityTier;
use std::env;
use std::thread;
use std::time::Duration;

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    let Some(track_a) = args.first() else {
        eprintln!("usage: gapless_test <track1> [track2]");
        return;
    };

    let player = PlayerHandle::spawn(
        |path| println!(">>> auto-advanced to {path}"),
        |err| eprintln!(">>> audio error: {err}"),
        |_| {},
    );

    player
        .send(AudioCommand::Load(track_a.clone()))
        .expect("send Load");
    println!("loading {track_a} (decodes in the background, auto-plays once ready)...");

    if let Some(track_b) = args.get(1) {
        player
            .send(AudioCommand::QueueNext(track_b.clone()))
            .expect("send QueueNext");
        println!("queued {track_b}");
    }

    let mut printed_fidelity = false;
    for i in 0.. {
        thread::sleep(Duration::from_millis(100));

        if !printed_fidelity {
            if let Some(tier) = player.current_fidelity() {
                match tier {
                    FidelityTier::ExclusiveBitPerfect { rate, depth } => {
                        println!(">>> fidelity: ExclusiveBitPerfect {rate}Hz (source {depth:?})");
                    }
                    FidelityTier::BestEffort { reason } => {
                        println!(">>> fidelity: BestEffort ({reason:?})");
                    }
                }
                printed_fidelity = true;
            }
        }

        if i % 5 == 0 {
            let f = player.frame(false);
            println!(
                "t={:>6.1}s  pos={:.1}/{:.1}s  bass={:.2} mid={:.2} treble={:.2}  M={:.1} LUFS",
                i as f64 * 0.1,
                f.position_secs,
                f.duration_secs,
                f.bands[0],
                f.bands[1],
                f.bands[2],
                f.momentary_lufs
            );
        }
    }
}
