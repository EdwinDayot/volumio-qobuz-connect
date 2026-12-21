//! Silent hardware regression test. The parent briefly suspends this process
//! after READY, then checks that callbacks resume after the forced ALSA XRUN.
use rodio::cpal::{
    self,
    traits::{DeviceTrait, HostTrait, StreamTrait},
};
use std::{
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
    time::Duration,
};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let calls = Arc::new(AtomicUsize::new(0));
    let errors = Arc::new(AtomicUsize::new(0));
    let underruns = Arc::new(AtomicUsize::new(0));
    let output = cpal::default_host()
        .default_output_device()
        .ok_or("No default output")?;
    let callback_calls = calls.clone();
    let callback_errors = errors.clone();
    let callback_underruns = underruns.clone();
    let stream = output.build_output_stream(
        &cpal::StreamConfig {
            channels: 2,
            sample_rate: 48_000,
            buffer_size: cpal::BufferSize::Fixed(4096),
        },
        move |samples: &mut [f32], _| {
            samples.fill(0.0);
            callback_calls.fetch_add(1, Ordering::Relaxed);
        },
        move |error| {
            if matches!(error, cpal::StreamError::BufferUnderrun) {
                callback_underruns.fetch_add(1, Ordering::Relaxed);
            } else if callback_errors.fetch_add(1, Ordering::Relaxed) < 3 {
                eprintln!("Audio callback: {error:?}");
            }
        },
        None,
    )?;
    stream.play()?;
    println!("READY");
    std::thread::sleep(Duration::from_secs(4));
    let calls = calls.load(Ordering::Relaxed);
    let errors = errors.load(Ordering::Relaxed);
    let underruns = underruns.load(Ordering::Relaxed);
    println!("{{\"callbacks\":{calls},\"underruns\":{underruns},\"errors\":{errors}}}");
    if calls <= 20 || underruns == 0 || errors != 0 {
        std::process::exit(1);
    }
    Ok(())
}
