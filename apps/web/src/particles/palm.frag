#version 300 es
precision mediump float;
in vec4 ink;
out vec4 pixel;
void main() {
  vec2 r = gl_PointCoord * 2. - 1.;
  float coverage = max(0., 1. - dot(r, r));
  pixel = vec4(ink.rgb, ink.a * coverage * sqrt(coverage));
}
