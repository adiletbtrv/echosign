#version 300 es
precision highp float;
layout(location = 0) in vec3 position;
layout(location = 1) in vec3 normal;
layout(location = 2) in float digit;
layout(location = 3) in vec3 curled;
layout(location = 4) in vec3 curledNormal;
layout(location = 5) in vec2 mark;
uniform float time;
uniform float gather;
uniform vec4 flexion;
uniform float logo;
uniform float scale;
uniform vec2 rotation;
uniform vec2 offset;
out vec4 ink;

mat2 turn(float a) {
  float c = cos(a), s = sin(a);
  return mat2(c, s, -s, c);
}

vec3 orient(vec3 p) {
  p.xz = turn(rotation.x) * p.xz;
  p.yz = turn(rotation.y - .12 * (1. - logo)) * p.yz;
  p.xy = turn(.22 * (1. - logo)) * p.xy;
  return p;
}

void main() {
  // Each vertex keeps the same path and delay through both directions of travel.
  vec4 seed = fract(float(gl_VertexID + 1) * vec4(.618034, .754877, .414214, .328173));
  seed.zw = fract(seed.zw * vec2(11.79, 27.1));
  float phase = seed.x * 6.2831853;
  float depth = seed.z - .5;
  float strand = seed.y * 2. - 1.;
  float drift = time * .38;
  float a = phase + drift * (1. + .24 * strand);
  float wave = sin(a * 3. - drift * 3. + strand * 1.6);
  float w = .61 + .12 * wave + .065 * sin(5. * a - time * .57) + strand * .14;
  float fleck = smoothstep(.84, 1., seed.w);
  w += depth * (.065 + fleck * .52);
  vec3 path = vec3(w * cos(a), w * sin(a), .42 * sin(a * 2. + time * .29 + strand * 1.9));
  path.yz = turn(.83 + .37 * sin(drift * 1.4)) * path.yz;
  path.xy = turn(.38 + .34 * cos(drift)) * path.xy;
  path.xy += vec2(.055 * sin(.74 * time + a), .04 * cos(.6 * time));

  vec3 p = path;
  float mixAmount = 0.;
  float light = 0.;
  float shade = 0.;
  // Free flight is the steady state. Skip finger, palm and lighting math then.
  if (gather > 0. && seed.w <= .97) {
    float bend = flexion[int(digit)];
    vec3 hand = mix(position, curled, bend) / 32000.;
    float wrist = (1. - smoothstep(-.85, -.37, hand.y)) * (1. - logo);
    float dust = smoothstep(.83, .97, seed.w);
    float swirl = phase + time * (.84 + seed.z * .61);
    vec3 flutter = vec3(cos(swirl), sin(swirl + strand), sin(swirl));
    vec3 form = mix(hand, vec3(mark, depth * .055), logo);
    form += flutter * (.003 + dust * mix(.086, .028, logo) + wrist * wrist * .18);
    vec3 n = orient(mix(normal, curledNormal, bend));
    // Small groups arrive together, with a few loose grains trailing behind.
    float delay = .16 * seed.z + .07 * dust + .05 * (form.y + 1.);
    float t = clamp((gather - delay) / .66, 0., 1.);
    mixAmount = t * t * (3. - 2. * t);
    p = mix(path, orient(form), mixAmount);
    float arc = 4. * mixAmount * (1. - mixAmount);
    p.xy += vec2(-path.y, path.x) * arc * (.13 + .24 * seed.y);

    float rim = pow(max(0., 1. - abs(n.z)), 2.);
    float facing = smoothstep(-.35, .35, n.z);
    light = max(0., dot(n, vec3(.55, -.39, .73)));
    shade = (.27 + .56 * light + .48 * rim) * (.38 + .62 * facing);
    shade *= (1. - .82 * wrist) * (1. - .62 * dust);
    shade = mix(shade, .55 - .27 * dust, logo);
  }
  p.xy *= 1. + .08 * p.z;
  p.xy += offset;
  gl_Position = vec4(p.xy + vec2(.015, -.01), 0., 1.);
  float alpha = mix(.4 + .22 * depth - .23 * fleck, shade, mixAmount);
  float value = clamp(.53 - p.y * .52 + .24 * depth + mixAmount * (1. - logo) * (light * .4 - .17), 0., 1.);
  vec3 blue = mix(vec3(.0, .42, 1.), vec3(.01, .029, .49), value);
  ink = vec4(blue, alpha * (.56 + seed.y * .81) * (1. - smoothstep(.935, 1., length(p.xy))));
  gl_PointSize = max(1.25, scale * (1.42 + seed.z * 1.62 + fleck * 1.4 + mixAmount * .6));
}
