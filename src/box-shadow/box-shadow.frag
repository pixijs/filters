precision highp float;
in vec2 vTextureCoord;
out vec4 finalColor;

uniform sampler2D uTexture;

uniform vec4 uRadius;
uniform vec4 uBox;
uniform mat3 uTransform;
uniform float uPixelSize;
uniform float uClip;
uniform float uShadowOnly;

const int MAX_SHADOWS = 4;
// Premultiplied color of each shadow
uniform vec4 uLayerColor[MAX_SHADOWS];
// offset.x, offset.y, sigma (blur / 2) and spread of each shadow
uniform vec4 uLayerParams[MAX_SHADOWS];
// 1 for each inset shadow
uniform vec4 uLayerInset;
uniform float uLayerCount;

const int SAMPLES = 8;
// Keeps a hard (blur: 0) edge anti-aliased instead of dividing by zero, in screen pixels
const float MIN_SIGMA = 0.35;

// Abramowitz & Stegun approximation of the error function
vec2 erf2(vec2 x)
{
    vec2 s = sign(x);
    vec2 a = abs(x);
    x = 1.0 + (0.278393 + (0.230389 + (0.000972 + 0.078108 * a) * a) * a) * a;
    x *= x;
    return s - s / (x * x);
}

float gaussian(float x, float sigma)
{
    return exp(-(x * x) / (2.0 * sigma * sigma)) / (2.50662827463 * sigma);
}

// Scale the radii (tl, tr, br, bl) down so adjacent corners never overlap (CSS corner overlap rule)
vec4 fitRadii(vec4 r, vec2 size)
{
    float f = min(1.0, min(
        min(size.x / max(r.x + r.y, 1e-5), size.x / max(r.w + r.z, 1e-5)),
        min(size.y / max(r.x + r.w, 1e-5), size.y / max(r.y + r.z, 1e-5))
    ));
    return r * max(f, 0.0);
}

// CSS shadow corner radius for a shape grown by `s` (negative shrinks); small radii stay sharper
vec4 spreadRadii(vec4 r, float s)
{
    if (s > 0.0)
    {
        vec4 t = min(r / s, 1.0) - 1.0;
        return max(r + s * (1.0 + t * t * t), 0.0);
    }
    return max(r + s, 0.0);
}

// How far corners of radius r pull a row's edge in, at distance d from the corners' side
vec2 cornerInset(vec2 r, float d)
{
    vec2 t = max(r - d, 0.0);
    return r - sqrt(max(r * r - t * t, 0.0));
}

// Coverage of one row of the rounded box (centered at the origin), blurred along x
float blurredRow(float x, float y, float sigma, vec4 r, vec2 halfSize)
{
    // (left, right) edge insets from the top (tl, tr) or bottom (bl, br) corners
    vec2 inset = max(cornerInset(r.xy, y + halfSize.y), cornerInset(r.wz, halfSize.y - y));
    vec2 edges = vec2(halfSize.x - inset.y, -halfSize.x + inset.x);
    vec2 e = erf2((edges - x) * (0.70710678 / sigma));
    return 0.5 * (e.x - e.y);
}

// Gaussian-blurred rounded box: exact along x, sampled along y
float blurredBox(vec2 point, vec2 lower, vec2 upper, vec4 r, float sigma)
{
    vec2 halfSize = (upper - lower) * 0.5;
    if (halfSize.x <= 0.0 || halfSize.y <= 0.0) return 0.0;

    point -= (lower + upper) * 0.5;

    // Only sample where the box and the Gaussian (±3σ) overlap
    float start = clamp(-3.0 * sigma, point.y - halfSize.y, point.y + halfSize.y);
    float end = clamp(3.0 * sigma, point.y - halfSize.y, point.y + halfSize.y);
    float dy = (end - start) / float(SAMPLES);
    float y = start + dy * 0.5;
    float value = 0.0;

    for (int i = 0; i < SAMPLES; i++)
    {
        value += blurredRow(point.x, point.y - y, sigma, r, halfSize) * gaussian(y, sigma) * dy;
        y += dy;
    }

    return value;
}

// Signed distance to a rounded box with per-corner radii (tl, tr, br, bl), y down
float roundedBoxSDF(vec2 point, vec2 lower, vec2 upper, vec4 r)
{
    vec2 halfSize = (upper - lower) * 0.5;
    vec2 p = point - (lower + upper) * 0.5;
    vec2 side = p.y < 0.0 ? r.xy : r.wz;
    float radius = p.x < 0.0 ? side.x : side.y;
    vec2 q = abs(p) - halfSize + radius;
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - radius;
}

void main(void)
{
    vec4 content = texture(uTexture, vTextureCoord) * (1.0 - uShadowOnly);

    // Everything is computed in the container's local space, so the shadow follows its transform
    vec2 point = (uTransform * vec3(vTextureCoord, 1.0)).xy;
    vec2 lower = uBox.xy;
    vec2 upper = uBox.zw;
    vec4 radius = fitRadii(uRadius, upper - lower);
    // Anti-aliased coverage of the rounded box, for clipping the content and the inset shadows
    float mask = clamp(0.5 - roundedBoxSDF(point, lower, upper, radius) / uPixelSize, 0.0, 1.0);
    int count = int(uLayerCount + 0.5);

    content *= mix(1.0, mask, uClip);

    // Like CSS, the first shadow is on top: each later shadow goes under the ones before it.
    // Indexed by the loop counter only, which WebGL 1 requires for uniform arrays
    vec4 outer = vec4(0.0);
    vec4 inner = vec4(0.0);

    for (int i = 0; i < MAX_SHADOWS; i++)
    {
        if (i >= count) break;

        vec4 params = uLayerParams[i];
        float inset = uLayerInset[i];
        float sigma = max(params.z, MIN_SIGMA * uPixelSize);
        // Outer shadows grow by the spread; an inset shadow's "hole" shrinks by it
        float grow = mix(params.w, -params.w, inset);
        float shape = blurredBox(point, lower + params.xy - grow, upper + params.xy + grow, spreadRadii(radius, grow), sigma);

        if (inset > 0.5)
        {
            inner += uLayerColor[i] * ((1.0 - shape) * mask) * (1.0 - inner.a);
        }
        else
        {
            outer += uLayerColor[i] * shape * (1.0 - outer.a);
        }
    }

    // Outer shadows under the content, inset shadows over it
    vec4 color = content + outer * (1.0 - content.a);

    finalColor = inner + color * (1.0 - inner.a);
}
