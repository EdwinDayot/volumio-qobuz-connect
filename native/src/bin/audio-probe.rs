//! Open and close Volumio's default ALSA output without playing any samples.
fn main() {
    match rodio::DeviceSinkBuilder::from_default_device() {
        Err(error) => eprintln!("Default audio configuration: {error}"),
        Ok(builder) => {
            println!("Default builder: {builder:?}");
            match builder
                .with_sample_rate(std::num::NonZero::new(48_000).unwrap())
                .with_buffer_size(rodio::cpal::BufferSize::Fixed(4096))
                .open_stream()
            {
                Ok(mut stream) => {
                    stream.log_on_drop(false);
                    println!("ALSA output opened: {:?}", stream.config());
                }
                Err(error) => eprintln!("Opening ALSA output: {error:?}"),
            }
        }
    }
}
