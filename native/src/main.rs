use controls_module::{Status, tracklist::PlayingEntity};
use player_module::{
    client::StreamClient, config::Config, database::Database, notification::NotificationBroadcast,
};
use serde_json::{Value, json};
use std::{path::PathBuf, sync::Arc, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    sync::{broadcast, mpsc, watch},
};
mod queue;

fn emit(value: Value) {
    println!("{value}");
}

#[tokio::main]
async fn main() {
    let _ = rustls::crypto::ring::default_provider().install_default();
    tracing_subscriber::fmt()
        .with_writer(std::io::stderr)
        .with_env_filter("warn")
        .with_ansi(false)
        .init();
    if let Err(error) = run().await {
        // Account tokens and provider responses must never enter Volumio's logs.
        eprintln!(
            "Qobuz receiver stopped: {}",
            std::any::type_name_of_val(&error)
        );
        std::process::exit(1);
    }
}

async fn run() -> Result<(), Box<dyn std::error::Error>> {
    let cache = PathBuf::from(std::env::var("QOBUZ_VOLUMIO_CACHE")?);
    std::fs::create_dir_all(&cache)?;
    let config = Config {
        cache_directory: cache,
        cache_ttl_hours: 1,
        use_file_based_streaming: false,
        ..Config::default()
    };
    let database = Arc::new(Database::new().await?);
    let client = Arc::new(StreamClient::new(
        None,
        config.max_audio_quality,
        false,
        database.clone(),
    ));
    let notices = Arc::new(NotificationBroadcast::new());
    let mut notice_rx = notices.subscribe();
    let mut player = cli_module::create_player(
        &config,
        database.clone(),
        client.clone(),
        notices,
        None,
        None,
        Some("volumio".into()),
    )
    .await?;
    let controls = player.controls();
    let mut status = player.status();
    let position = player.position();
    let tracks = player.tracklist();
    let volume = player.volume();
    let active = player.active();
    let (exit, exit_rx) = broadcast::channel(2);
    let (devices, _) = watch::channel(Vec::new());
    let (_activate, activations) = mpsc::unbounded_channel();

    let queue_client = client.clone();
    let mut queue_tracks = tracks.clone();
    tokio::spawn(async move {
        let mut revision = 0_u64;
        emit(queue::snapshot(&queue_tracks.borrow(), false, revision));
        while queue_tracks.changed().await.is_ok() {
            revision = revision.saturating_add(1);
            let available = queue_client.credentials_is_set().unwrap_or(false);
            emit(queue::snapshot(
                &queue_tracks.borrow_and_update(),
                available,
                revision,
            ));
        }
    });

    let connect = connect_module::run_connect(
        client,
        std::env::var("QOBUZ_VOLUMIO_NAME")?,
        controls.clone(),
        position.clone(),
        tracks.clone(),
        player.status(),
        volume.clone(),
        config.max_audio_quality,
        devices,
        activations,
        39621,
    );
    tokio::spawn(async move {
        if connect.await.is_err() {
            emit(json!({"event":"error", "message":"Connexion Qobuz interrompue"}));
        }
        let _ = exit.send(true);
    });

    let input_controls = controls.clone();
    tokio::spawn(async move {
        let mut lines = BufReader::new(tokio::io::stdin()).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            let Ok(command) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            match command["command"].as_str() {
                Some("play") => input_controls.play(),
                Some("pause") => input_controls.pause(),
                Some("stop") => input_controls.stop(),
                Some("next") => input_controls.next(),
                Some("previous") => input_controls.previous(),
                Some("seek") => {
                    if let Some(ms) = command["position"].as_u64() {
                        input_controls.seek(Duration::from_millis(ms.min(86_400_000)));
                    }
                }
                _ => {}
            }
        }
        // The supervising Volumio process disappeared: release its audio device.
        std::process::exit(0);
    });

    let signal_controls = controls.clone();
    tokio::spawn(async move {
        let Ok(mut signal) =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::user_defined1())
        else {
            return;
        };
        while signal.recv().await.is_some() {
            signal_controls.stop();
        }
    });

    tokio::spawn(async move {
        let mut timer = tokio::time::interval(Duration::from_millis(250));
        loop {
            tokio::select! {
                _ = timer.tick() => {},
                changed = status.changed() => if changed.is_err() { return },
            }
            let current = tracks.borrow().current_playing_entity();
            let track = match current {
                Some(PlayingEntity::Track(track)) => Some(track),
                _ => None,
            };
            let state = match *status.borrow() {
                Status::Playing => "play",
                Status::Buffering => "buffering",
                Status::Paused => "pause",
            };
            emit(json!({"event":"state", "status":state,
                "position":position.borrow().as_millis() as u64,
                "active":*active.borrow(),
                "audio_open":player_module::volumio_audio::is_open(),
                "track":track}));
        }
    });
    tokio::spawn(async move {
        while notice_rx.recv().await.is_ok() {
            emit(
                json!({"event":"notice", "message":"Qobuz a signalé un problème de lecture. Réessaie depuis l’application."}),
            );
        }
    });
    cli_module::spawn_clean_up(database, config.cache_ttl_hours);
    emit(json!({"event":"ready"}));
    player.player_loop(exit_rx).await?;
    Ok(())
}
