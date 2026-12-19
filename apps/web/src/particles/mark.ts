// Sample the header's round strokes uniformly by area, independent of flight
// phase. Each stroke receives particles from all sides of the stream.
const lengths = [5, 19, 30, 19, 5];
const centers = [-2.5, -1.5, 0, .5, 1.5];
const radius = 2.2;
const capArea = Math.PI * radius * radius;
const areas = lengths.map(length => length * 2 * radius + capArea);
const total = areas.reduce((sum, area) => sum + area);

export function sampleMark(count: number) {
  const points = new Float32Array(count * 2);
  let state = 741;
  function random() {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  }
  for (let i = 0; i < count; i++) {
    let area = random() * total;
    let bar = 0;
    while (area >= areas[bar]) area -= areas[bar++];
    let x, y;
    if (area < capArea) {
      const angle = random() * Math.PI * 2;
      const r = Math.sqrt(random()) * radius;
      x = r * Math.cos(angle);
      y = r * Math.sin(angle);
      y += Math.sign(y) * lengths[bar] / 2;
    } else {
      x = (2 * random() - 1) * radius;
      y = (random() - .5) * lengths[bar];
    }
    points[i * 2] = (8 * (bar - 2) + x) * .043;
    points[i * 2 + 1] = (centers[bar] + y) * .043;
  }
  return points;
}
