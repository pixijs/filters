// Same order as the uniform groups in BoxShadowFilter.ts
struct BoxShadowUniforms {
  uRadius: vec4<f32>,
  uBox: vec4<f32>,
  uTransform: mat3x3<f32>,
  uPixelSize: f32,
  uClip: f32,
  uShadowOnly: f32,
};

const MAX_SHADOWS: i32 = 4;

struct BoxShadowLayers {
  // Premultiplied color of each shadow
  uLayerColor: array<vec4<f32>, 4>,
  // offset.x, offset.y, sigma (blur / 2) and spread of each shadow
  uLayerParams: array<vec4<f32>, 4>,
  // 1 for each inset shadow
  uLayerInset: vec4<f32>,
  uLayerCount: f32,
};

struct GlobalFilterUniforms {
  uInputSize:vec4<f32>,
  uInputPixel:vec4<f32>,
  uInputClamp:vec4<f32>,
  uOutputFrame:vec4<f32>,
  uGlobalFrame:vec4<f32>,
  uOutputTexture:vec4<f32>,
};

@group(0) @binding(0) var<uniform> gfu: GlobalFilterUniforms;

@group(0) @binding(1) var uTexture: texture_2d<f32>;
@group(0) @binding(2) var uSampler: sampler;
@group(1) @binding(0) var<uniform> boxShadowUniforms : BoxShadowUniforms;
@group(1) @binding(1) var<uniform> boxShadowLayers : BoxShadowLayers;

const SAMPLES: i32 = 8;
// Keeps a hard (blur: 0) edge anti-aliased instead of dividing by zero, in screen pixels
const MIN_SIGMA: f32 = 0.35;

// Abramowitz & Stegun approximation of the error function
fn erf2(v: vec2<f32>) -> vec2<f32> {
  let s = sign(v);
  let a = abs(v);
  var x = 1.0 + (0.278393 + (0.230389 + (0.000972 + 0.078108 * a) * a) * a) * a;
  x *= x;
  return s - s / (x * x);
}

fn gaussian(x: f32, sigma: f32) -> f32 {
  return exp(-(x * x) / (2.0 * sigma * sigma)) / (2.50662827463 * sigma);
}

// Scale the radii (tl, tr, br, bl) down so adjacent corners never overlap (CSS corner overlap rule)
fn fitRadii(r: vec4<f32>, size: vec2<f32>) -> vec4<f32> {
  let f = min(1.0, min(
    min(size.x / max(r.x + r.y, 1e-5), size.x / max(r.w + r.z, 1e-5)),
    min(size.y / max(r.x + r.w, 1e-5), size.y / max(r.y + r.z, 1e-5))
  ));
  return r * max(f, 0.0);
}

// CSS shadow corner radius for a shape grown by `s` (negative shrinks); small radii stay sharper
fn spreadRadii(r: vec4<f32>, s: f32) -> vec4<f32> {
  if (s > 0.0) {
    let t = min(r / s, vec4<f32>(1.0)) - 1.0;
    return max(r + s * (1.0 + t * t * t), vec4<f32>(0.0));
  }
  return max(r + s, vec4<f32>(0.0));
}

// How far corners of radius r pull a row's edge in, at distance d from the corners' side
fn cornerInset(r: vec2<f32>, d: f32) -> vec2<f32> {
  let t = max(r - d, vec2<f32>(0.0));
  return r - sqrt(max(r * r - t * t, vec2<f32>(0.0)));
}

// Coverage of one row of the rounded box (centered at the origin), blurred along x
fn blurredRow(x: f32, y: f32, sigma: f32, r: vec4<f32>, halfSize: vec2<f32>) -> f32 {
  // (left, right) edge insets from the top (tl, tr) or bottom (bl, br) corners
  let inset = max(cornerInset(r.xy, y + halfSize.y), cornerInset(r.wz, halfSize.y - y));
  let edges = vec2<f32>(halfSize.x - inset.y, -halfSize.x + inset.x);
  let e = erf2((edges - x) * (0.70710678 / sigma));
  return 0.5 * (e.x - e.y);
}

// Gaussian-blurred rounded box: exact along x, sampled along y
fn blurredBox(pointIn: vec2<f32>, lower: vec2<f32>, upper: vec2<f32>, r: vec4<f32>, sigma: f32) -> f32 {
  let halfSize = (upper - lower) * 0.5;
  if (halfSize.x <= 0.0 || halfSize.y <= 0.0) {
    return 0.0;
  }

  let point = pointIn - (lower + upper) * 0.5;

  // Only sample where the box and the Gaussian (±3σ) overlap
  let start = clamp(-3.0 * sigma, point.y - halfSize.y, point.y + halfSize.y);
  let end = clamp(3.0 * sigma, point.y - halfSize.y, point.y + halfSize.y);
  let dy = (end - start) / f32(SAMPLES);
  var y = start + dy * 0.5;
  var value = 0.0;

  for (var i = 0; i < SAMPLES; i++) {
    value += blurredRow(point.x, point.y - y, sigma, r, halfSize) * gaussian(y, sigma) * dy;
    y += dy;
  }

  return value;
}

// Signed distance to a rounded box with per-corner radii (tl, tr, br, bl), y down
fn roundedBoxSDF(point: vec2<f32>, lower: vec2<f32>, upper: vec2<f32>, r: vec4<f32>) -> f32 {
  let halfSize = (upper - lower) * 0.5;
  let p = point - (lower + upper) * 0.5;
  let side = select(r.wz, r.xy, p.y < 0.0);
  let radius = select(side.y, side.x, p.x < 0.0);
  let q = abs(p) - halfSize + radius;
  return length(max(q, vec2<f32>(0.0))) + min(max(q.x, q.y), 0.0) - radius;
}

@fragment
fn mainFragment(
  @builtin(position) position: vec4<f32>,
  @location(0) uv : vec2<f32>
) -> @location(0) vec4<f32> {
  let u = boxShadowUniforms;
  let sampled = textureSample(uTexture, uSampler, uv) * (1.0 - u.uShadowOnly);

  // Everything is computed in the container's local space, so the shadow follows its transform
  let point = (u.uTransform * vec3<f32>(uv, 1.0)).xy;
  let lower = u.uBox.xy;
  let upper = u.uBox.zw;
  let radius = fitRadii(u.uRadius, upper - lower);
  // Anti-aliased coverage of the rounded box, for clipping the content and the inset shadows
  let mask = clamp(0.5 - roundedBoxSDF(point, lower, upper, radius) / u.uPixelSize, 0.0, 1.0);
  let content = sampled * mix(1.0, mask, u.uClip);
  let count = i32(boxShadowLayers.uLayerCount + 0.5);

  // Like CSS, the first shadow is on top: each later shadow goes under the ones before it
  var outer = vec4<f32>(0.0);
  var inner = vec4<f32>(0.0);

  for (var i = 0; i < MAX_SHADOWS; i++) {
    if (i >= count) {
      break;
    }

    let params = boxShadowLayers.uLayerParams[i];
    let inset = boxShadowLayers.uLayerInset[i];
    let color = boxShadowLayers.uLayerColor[i];
    let sigma = max(params.z, MIN_SIGMA * u.uPixelSize);
    // Outer shadows grow by the spread; an inset shadow's "hole" shrinks by it
    let grow = mix(params.w, -params.w, inset);
    let shape = blurredBox(point, lower + params.xy - grow, upper + params.xy + grow, spreadRadii(radius, grow), sigma);

    if (inset > 0.5) {
      inner += color * ((1.0 - shape) * mask) * (1.0 - inner.a);
    } else {
      outer += color * shape * (1.0 - outer.a);
    }
  }

  // Outer shadows under the content, inset shadows over it
  let below = content + outer * (1.0 - content.a);

  return inner + below * (1.0 - inner.a);
}
