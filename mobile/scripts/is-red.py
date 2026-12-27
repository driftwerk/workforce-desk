"""Whether a tenth of a small BMP or more is plainly red: exits 0 if so."""

import struct
import sys

with open(sys.argv[1], "rb") as file:
    data = file.read()
start = struct.unpack_from("<I", data, 10)[0]
width, height, _, bits = struct.unpack_from("<iiHH", data, 18)
step = bits // 8
row = (width * step + 3) // 4 * 4
red = 0
for y in range(abs(height)):
    for x in range(width):
        at = start + y * row + x * step
        b, g, r = data[at : at + 3]
        red += r > 180 and g < 90 and b < 90
sys.exit(0 if red * 10 >= width * abs(height) else 1)
