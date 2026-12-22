// Draws the planet with a fragment shader: noise terrain and clouds on a turning sphere,
// lit from the upper left like the Orbit logo, with an atmosphere around the limb.

const vertex = `attribute vec2 p; void main() { gl_Position = vec4(p, 0., 1.); }`;

const fragment = `
precision highp float;
uniform vec2 center;
uniform float radius;
uniform float time;

float hash(vec3 p) {
  p = fract(p * .3183099 + .1);
  p *= 17.;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
float noise(vec3 x) {
  vec3 i = floor(x), f = fract(x);
  f = f * f * (3. - 2. * f);
  return mix(
    mix(mix(hash(i), hash(i + vec3(1,0,0)), f.x), mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
    mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x), mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y),
    f.z);
}
float fbm(vec3 p) {
  float v = 0., a = .5;
  for (int i = 0; i < 5; i++) { v += a * noise(p); p = p * 2.03 + 7.1; a *= .5; }
  return v;
}

void main() {
  vec2 uv = (gl_FragCoord.xy - center) / radius;
  float d = length(uv);
  vec3 light = normalize(vec3(-.62, .66, .42));
  float side = dot(uv / max(d, .001), normalize(light.xy));
  float lit = smoothstep(-.75, 1., side);
  float px = 1. / radius;

  float halo = exp(-(d - 1.) * 9.) * .5 + exp(-(d - 1.) * 2.6) * .16;
  vec3 air = mix(vec3(.24, .2, .85), vec3(.68, .42, 1.), lit) * halo * (.12 + lit * lit);
  vec4 color = vec4(air, max(air.r, max(air.g, air.b)));

  if (d < 1. + px) {
    float z = sqrt(max(0., 1. - d * d));
    vec3 n = vec3(uv, z);
    // Lean the axis, then spin. Large radii show little of the surface, so add detail there.
    float detail = clamp(radius / 320., 1., 2.6);
    vec3 q = vec3(n.x * .93 + n.y * .37, n.y * .93 - n.x * .37, n.z);
    float spin = time * .045;
    q = vec3(q.x * cos(spin) + q.z * sin(spin), q.y, q.z * cos(spin) - q.x * sin(spin));
    vec3 s = q * vec3(2., 3.4, 2.) * detail;
    float warp = fbm(s + 3.);
    float land = fbm(s * 1.4 + warp * 1.8);
    float cloud = smoothstep(.46, .78, fbm(s * vec3(1.1, 1.9, 1.1) + warp * 2.4 + time * .012));

    float day = smoothstep(-.25, .95, dot(n, light));
    vec3 ground = mix(vec3(.05, .05, .2), vec3(.25, .2, .66), smoothstep(.3, .62, land));
    ground = mix(ground, vec3(.5, .27, .5), smoothstep(.58, .78, land) * .75);
    vec3 surface = ground * (.05 + day * 1.05);
    surface += vec3(.98, .8, .95) * cloud * day * .62;

    float rim = pow(1. - z, 3.2);
    surface += mix(vec3(.13, .24, .85), vec3(.8, .56, 1.), lit) * rim * (.22 + lit * 1.05);
    surface += vec3(1., .94, 1.) * pow(1. - z, 9.) * smoothstep(.45, 1., side) * .9;
    float inside = smoothstep(1. + px, 1. - px, d);
    color = mix(color, vec4(surface, 1.), inside);
  }
  // Dither, since eight-bit dark gradients band visibly.
  color.rgb += (hash(vec3(gl_FragCoord.xy, 1.)) - .5) / 255.;
  gl_FragColor = color;
}`;

export function createPlanet(canvas) {
  const gl = canvas.getContext('webgl', {
    alpha: true,
    premultipliedAlpha: true,
    antialias: false,
  });
  if (!gl) return null;

  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    console.warn('Planet shader failed to link', gl.getProgramInfoLog(program));
    return null;
  }
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const position = gl.getAttribLocation(program, 'p');
  gl.enableVertexAttribArray(position);
  gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
  const uniform = (name) => gl.getUniformLocation(program, name);
  const at = { center: uniform('center'), radius: uniform('radius'), time: uniform('time') };

  let scale = 1;
  let limit = 1.5;
  let cssWidth = 0;
  let cssHeight = 0;
  return {
    soften() {
      if (limit <= 0.5) return;
      limit = Math.max(0.5, Math.min(limit, scale) * 0.75);
      this.resize(cssWidth, cssHeight);
    },
    resize(width, height) {
      // The surface is soft, so full retina resolution costs a lot and shows little.
      scale = Math.min(devicePixelRatio || 1, limit);
      cssWidth = width;
      cssHeight = height;
      canvas.width = width * scale;
      canvas.height = height * scale;
      gl.viewport(0, 0, canvas.width, canvas.height);
    },
    render(x, y, radius, time) {
      gl.uniform2f(at.center, x * scale, (cssHeight - y) * scale);
      gl.uniform1f(at.radius, radius * scale);
      gl.uniform1f(at.time, time);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
  };
}
