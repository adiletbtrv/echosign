#version 300 es
precision highp float;
layout(location = 0) in vec3 position;
layout(location = 1) in vec3 normal;
layout(location = 2) in float digit;
layout(location = 3) in vec3 curled;
layout(location = 4) in vec3 curledNormal;
layout(location = 5) in vec3 arc;
uniform float time;
uniform float gather;
uniform vec4 flexion;
uniform float logo;
uniform float scale;
uniform vec2 rotation;
out vec4 ink;

mat2 turn(float a) {
  float c = cos(a), s = sin(a);
  return mat2(c, s, -s, c);
}

vec3 orient(vec3 p) {
  p.xz = turn(rotation.x) * p.xz;
  p.yz = turn(rotation.y - .12) * p.yz;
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

  float bend = flexion[int(digit)];
  float curve = 4. * bend * (1. - bend);
  vec3 hand = mix(position, curled, bend) / 256. + arc * (curve / 1.5);
  hand /= 125.;
  float wrist = (1. - smoothstep(-.85, -.37, hand.y)) * (1. - logo);

  // The five round strokes of the header mark, in its 40-unit viewBox.
  // Allocate points by stroke length, including both caps.
  float distanceAlong = seed.x * 100.;
  float bar = distanceAlong < 9.4 ? 0. : distanceAlong < 32.8 ? 1. :
              distanceAlong < 67.2 ? 2. : distanceAlong < 90.6 ? 3. : 4.;
  const float heights[5] = float[5](5., 19., 30., 19., 5.);
  const float offsets[5] = float[5](-2.5, -1.5, 0., .5, 1.5);
  float height = heights[int(bar)];
  float offset = offsets[int(bar)];
  float along = strand * (.5 * height + 2.2);
  float cap = along - clamp(along, -.5 * height, .5 * height);
  float radius = sqrt(max(0., 4.84 - cap * cap));
  float angle = fract(seed.x * 51.7 + seed.z * 7.1 + seed.y * seed.w * 13.) * 6.2831853;
  vec3 radial = vec3(cos(angle) * radius, cap, sin(angle) * radius);
  vec3 mark = vec3(8. * (bar - 2.) + radial.x, offset + along, radial.z) * .043;
  float morph = smoothstep(.17 * seed.z, .83 + .17 * seed.z, logo);
  float trail = 4. * morph * (1. - morph);
  float dust = smoothstep(.83, .97, seed.w);
  float swirl = phase + time * (.84 + seed.z * .61);
  vec3 flutter = vec3(cos(swirl), sin(swirl + strand), sin(swirl));
  vec3 form = mix(hand, mark, morph) + flutter * (.004 + .086 * dust + wrist * wrist * .18);
  vec3 n = orient(mix(mix(normal, curledNormal, bend), radial / 2.2, morph));
  float pull = smoothstep(.22 * seed.z, .78 + .22 * seed.z, gather);
  float mixAmount = seed.w > .97 ? 0. : pull * (1. - trail * (.55 + .44 * seed.y));
  vec3 p = mix(path, orient(form), mixAmount);
  float twist = .84 * trail * pull + .95 * pull * (1. - pull);
  p.xy = turn(twist * strand) * p.xy;
  p.xy *= 1. + .08 * p.z;
  gl_Position = vec4(p.xy + vec2(.015, -.01), 0., 1.);

  float rim = pow(max(0., 1. - abs(n.z)), 2.);
  float facing = smoothstep(-.35, .35, n.z);
  float light = max(0., dot(n, vec3(.55, -.39, .73)));
  float shade = (.27 + .56 * light + .48 * rim) * (.38 + .62 * facing);
  shade *= (1. - .82 * wrist) * (1. - .62 * dust);
  float alpha = mix(.4 + .22 * depth - .23 * fleck, shade, mixAmount);
  float value = clamp(.53 - p.y * .52 + .24 * depth + mixAmount * (light * .4 - .17), 0., 1.);
  vec3 blue = mix(vec3(.0, .42, 1.), vec3(.01, .029, .49), value);
  ink = vec4(blue, alpha * (.56 + seed.y * .81) * (1. - smoothstep(.935, 1., length(p.xy))));
  gl_PointSize = max(1.25, scale * (1.42 + seed.z * 1.62 + fleck * 1.4 + mixAmount * .6));
}
