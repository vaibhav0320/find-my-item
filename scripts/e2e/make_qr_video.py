"""Makes a tiny MJPEG video of one place's QR label, for Chrome's fake camera (--use-file-for-fake-video-capture).

    make_qr_video.py <api-base-url> <location-id> <out.mjpeg>
"""
import io
import json
import ssl
import sys
import urllib.request
from pathlib import Path

import qrcode
from PIL import Image

base, location_id, out = sys.argv[1], sys.argv[2], Path(sys.argv[3])
context = ssl._create_unverified_context() if base.startswith("https") else None  # our own throwaway server
place = json.load(urllib.request.urlopen(f"{base}/api/locations/{location_id}", context=context))

code = qrcode.make(place["scan_url"]).convert("RGB").resize((400, 400), Image.NEAREST)
frame = Image.new("RGB", (640, 480), "white")
frame.paste(code, (120, 40))
jpeg = io.BytesIO()
frame.save(jpeg, "JPEG", quality=92)
out.write_bytes(jpeg.getvalue() * 30)  # an MJPEG file is just JPEG frames one after another
print(f"{place['code']} -> {place['scan_url']}")
