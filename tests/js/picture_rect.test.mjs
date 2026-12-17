// M2-07 C2: a picture has ONE whole-pixel rectangle (pictureRect). Found on the real host: a 96 x 64 picture at fit on a
// 1064 x 768 stage is 1064 x 709.333, and painting it into that fractional rectangle under a whole-pixel clip left the
// outermost row partly covered (0.67), so the 1 px outline read dark on bright pictures.
import test from "node:test";
import assert from "node:assert/strict";
import { pictureRect } from "../../web/filmhouse_ui_core.js";

test("a fractional fit is snapped to whole pixels whose edges are the rounded edges", () => {
  const r = pictureRect(96, 64, 1064, 768);
  for (const key of ["x", "y", "w", "h"]) assert.ok(Number.isInteger(r[key]), `${key} is ${r[key]}`);
  // exact: x 0, y 29.333, w 1064, h 709.333 -> rows 29 .. 739
  assert.deepEqual([r.x, r.y, r.w, r.h], [0, 29, 1064, 710]);
  assert.ok(Math.abs(r.scale - 1064 / 96) < 1e-12, "the scale stays the exact fit scale");
});

test("a rectangle drawn at its own snapped edges covers no row partly (draw rect equals clip rect)", () => {
  for (const [sw, sh, dw, dh, zoom, px, py] of [[96, 64, 1064, 768, 1, 0, 0], [320, 192, 1064, 768, 1, 0, 0], [1024, 576, 1064, 598, 1, 0, 0], [96, 64, 1064, 768, 2.5, 13.3, -7.7], [97, 61, 531, 480, 1, 0, 0]]) {
    const r = pictureRect(sw, sh, dw, dh, zoom, px, py);
    const scale = Math.min(dw / sw, dh / sh) * zoom;
    const top = (dh - sh * scale) / 2 + py, left = (dw - sw * scale) / 2 + px;
    assert.equal(r.x, Math.round(left));
    assert.equal(r.y, Math.round(top));
    assert.equal(r.x + r.w, Math.round(left + sw * scale));
    assert.equal(r.y + r.h, Math.round(top + sh * scale));
    for (const key of ["x", "y", "w", "h"]) assert.ok(Number.isInteger(r[key]));
  }
});
