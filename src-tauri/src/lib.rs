#[cfg(target_os = "android")]
mod android;
mod app;
pub mod audio;
pub mod beat;
pub mod cache;
pub mod covers;
pub mod decode;
mod desktop;
pub mod fidelity;
pub mod hwparams;
pub mod import;
pub mod log;
pub mod lyrics;
pub mod onset;
pub mod output;
pub mod pacing;
pub mod scan;
pub mod programs;
pub mod resample;
#[cfg(test)]
mod rhythm_tests;
pub mod search;
#[cfg(target_os = "linux")]
pub mod reserve;
pub mod sysinfo;
pub mod tape;
pub mod tempo;

pub use app::run;
