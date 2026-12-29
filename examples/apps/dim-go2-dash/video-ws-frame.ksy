meta:
  id: video_ws_frame
  endian: le
doc: One message of Go2 Ctrl's video WebSocket (GET api/drive/video.ws).
seq:
  - id: keyframe
    type: u1
    doc: 1 for a keyframe, else 0
  - id: micros
    type: u8
    doc: microseconds since the stream started
  - id: access_unit
    size-eos: true
    doc: one H.264 Annex B access unit
