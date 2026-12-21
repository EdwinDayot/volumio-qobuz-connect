//! The Node controller grants audio ownership before ALSA is opened.
use crate::{AppResult, error::PlayerError};
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::{Ipv4Addr, SocketAddrV4, TcpStream},
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};
static OPEN: AtomicBool = AtomicBool::new(false);
pub fn is_open() -> bool {
    OPEN.load(Ordering::Acquire)
}

pub fn acquire() -> AppResult<()> {
    // Mark the pending open before requesting a grant. A source switch must
    // also wait for an open that was granted but has not reached ALSA yet.
    if let Ok(path) = std::env::var("QOBUZ_VOLUMIO_AUDIO_LOCK") {
        std::fs::write(path, b"pending\n").map_err(|_| PlayerError::SinkDeviceError {
            message: "Cannot mark audio request".into(),
        })?;
    }
    let grant = || -> Result<(), Box<dyn std::error::Error>> {
        let port: u16 = std::env::var("QOBUZ_VOLUMIO_BRIDGE_PORT")?.parse()?;
        let token = std::env::var("QOBUZ_VOLUMIO_BRIDGE_TOKEN")?;
        let mut socket = TcpStream::connect_timeout(
            &SocketAddrV4::new(Ipv4Addr::LOCALHOST, port).into(),
            Duration::from_secs(3),
        )?;
        socket.set_read_timeout(Some(Duration::from_secs(8)))?;
        socket.set_write_timeout(Some(Duration::from_secs(3)))?;
        write!(
            socket,
            "GET /acquire HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer {token}\r\nConnection: close\r\n\r\n"
        )?;
        let mut reply = String::new();
        BufReader::new(socket).take(128).read_line(&mut reply)?;
        if !reply.starts_with("HTTP/1.1 200 ") {
            return Err("Audio ownership refused".into());
        }
        Ok(())
    };
    grant().map_err(|_| {
        released();
        PlayerError::SinkDeviceError {
            message: "Volumio n’a pas libéré la sortie audio".into(),
        }
    })
}

pub fn opened() -> AppResult<()> {
    if let Ok(path) = std::env::var("QOBUZ_VOLUMIO_AUDIO_LOCK") {
        std::fs::write(path, b"open\n").map_err(|_| PlayerError::SinkDeviceError {
            message: "Cannot mark audio ownership".into(),
        })?;
    }
    OPEN.store(true, Ordering::Release);
    Ok(())
}
pub fn released() {
    OPEN.store(false, Ordering::Release);
    if let Ok(path) = std::env::var("QOBUZ_VOLUMIO_AUDIO_LOCK") {
        let _ = std::fs::remove_file(path);
    }
}
