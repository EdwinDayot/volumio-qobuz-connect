use controls_module::tracklist::Tracklist;
use serde_json::{Value, json};

/// Read-only metadata: occurrence IDs keep duplicates distinguishable, and are
/// strings so the bridge never rounds a u64 into a JavaScript number.
pub fn snapshot(list: &Tracklist, available: bool, revision: u64) -> Value {
    let items: Vec<Value> = if available {
        list.queue()
            .iter()
            .map(|item| {
                json!({
                    "id": item.queue_id.to_string(),
                    "title": item.track.title,
                    "artist": item.track.artist_name.as_deref().unwrap_or_default(),
                    "album": item.track.album_title.as_deref().unwrap_or_default(),
                    "albumart": item.track.image,
                    "duration": item.track.duration_seconds
                })
            })
            .collect()
    } else {
        Vec::new()
    };
    json!({"event":"queue", "revision":revision, "available":available,
        "current_id":if available {list.current_queue_id().map(|id| id.to_string())} else {None},
        "items":items})
}

#[cfg(test)]
mod tests {
    use super::*;
    use controls_module::{
        models::{Track, TrackStatus},
        tracklist::{QueueItem, TracklistType},
    };

    fn list() -> Tracklist {
        Tracklist::new(
            TracklistType::Tracks,
            vec![
                QueueItem {
                    queue_id: 9_007_199_254_740_993,
                    track: Track {
                        id: 42,
                        title: "First occurrence".into(),
                        ..Track::default()
                    },
                    ..QueueItem::default()
                },
                QueueItem {
                    queue_id: 9_007_199_254_740_994,
                    track: Track {
                        id: 42,
                        title: "Second occurrence".into(),
                        status: TrackStatus::Playing,
                        ..Track::default()
                    },
                    ..QueueItem::default()
                },
            ],
        )
    }

    #[test]
    fn duplicate_tracks_keep_their_occurrence_order_and_exact_ids() {
        let state = snapshot(&list(), true, 3);
        assert_eq!(state["items"][0]["id"], "9007199254740993");
        assert_eq!(state["items"][1]["id"], "9007199254740994");
        assert_eq!(state["current_id"], "9007199254740994");
    }

    #[test]
    fn no_metadata_is_exposed_before_a_live_queue_is_received() {
        let state = snapshot(&list(), false, 0);
        assert!(state["items"].as_array().unwrap().is_empty());
        assert!(state["current_id"].is_null());
    }
}
