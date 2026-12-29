meta:
  id: mid360_full_points
  endian: le
doc: |
  The data bytes of a Mid-360 cloud in point_format "full" (22 bytes a point): x, y, z in metres, intensity,
  the point's time after the header stamp in nanoseconds, the Livox tag byte, and the scan line (always 0).
seq:
  - id: points
    type: point
    repeat: eos
types:
  point:
    seq:
      - { id: x, type: f4 }
      - { id: y, type: f4 }
      - { id: z, type: f4 }
      - { id: intensity, type: f4 }
      - { id: offset_time, type: u4 }
      - { id: tag, type: u1 }
      - { id: line, type: u1 }
