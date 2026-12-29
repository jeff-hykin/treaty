meta:
  id: mid360_minimal_points
  endian: le
doc: |
  The data bytes of a Mid-360 cloud in point_format "minimal" (16 bytes a point): x, y, z in metres,
  then the point's time after the header stamp in nanoseconds.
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
      - { id: offset_time, type: u4 }
