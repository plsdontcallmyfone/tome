// @ts-nocheck
/*
 * TOME face - interactive logo mascot
 * Design & development: Rushu (VSLVFX)
 *
 * The owner's script (TOME Face v1, tome-face.js), adapted to mount into a given element: three.js comes
 * from the bundle (an extension page may not load remote code), nothing is written to the page's CSS
 * variables or to window, every listener is removed on destroy, and it stops drawing while it rests or is
 * out of view. The face geometry, springs, moods and tints are the owner's; do not redraw them.
 *
 * At rest it is the exact TOME logo. It follows the cursor, reacts per part (eyes, nose, smile),
 * builds emotions from clicks (curious > giggly > fed up > angry), loves being petted, gets sad when shoved,
 * and turns green while it works on a question. Colours only tint while it feels something.
 */
import * as THREE from 'three';

const P = (x, y, z = 0) => new THREE.Vector3((x - 500) / 100, -(y - 532) / 100, z);
const R = 0.3175;                                 // stroke 63.5 -> radius .3175

class Spring {
  constructor(v = 0, k = 120, d = 14) { this.v = v; this.t = v; this.vel = 0; this.k = k; this.d = d; }
  step(dt) { this.vel += (this.k * (this.t - this.v) - this.d * this.vel) * dt; this.v += this.vel * dt; }
  kick(x) { this.vel += x; }
}
const lerp = (a, b, k) => a + (b - a) * k, rand = (a, b) => a + Math.random() * (b - a), clamp = (x, a, b) => Math.min(b, Math.max(a, x));

/** Mounts the face into `host` (a positioned box). opts: ink, zoom (half the box height in face units; the face is about 4.4 tall), gaze, reach. */
export function createFace(host, opts = {}) {
// ---------- scene ----------
const renderer = new THREE.WebGLRenderer({ antialias:true, alpha:true });
const gz = opts.gaze ?? 1, reach = opts.reach ?? 0;                  // how far the head travels; how far away the cursor still pulls it
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
const box = () => host.getBoundingClientRect();
host.append(renderer.domElement);
const cvs = renderer.domElement;
cvs.style.cssText = 'position:absolute;inset:0;display:block;touch-action:none';
const scene = new THREE.Scene();
const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 100); camera.position.set(0, 0, 20);
let halfH = opts.zoom ?? 4.55;
scene.add(new THREE.HemisphereLight(0xffffff, 0x777777, 2.3));
const key = new THREE.DirectionalLight(0xffffff, 1.4); key.position.set(3, 4, 6); scene.add(key);
// each part has its own material, so hovering one part can tint just that part (owner 2026-11-11)
const materials = [];

function stroke(curve, segs = 40) {
  const g = new THREE.Group(), cap = new THREE.SphereGeometry(R, 24, 16);
  const material = new THREE.MeshBasicMaterial(); materials.push(material);
  const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, segs, R, 20, false), material);
  const a = new THREE.Mesh(cap, material), b = new THREE.Mesh(cap, material);
  g.add(tube, a, b); g.userData = { tube, a, b, segs, material }; restroke(g, curve); return g;
}
function restroke(g, curve) {
  const { tube, a, b, segs } = g.userData;
  tube.geometry.dispose(); tube.geometry = new THREE.TubeGeometry(curve, segs, R, 20, false);
  a.position.copy(curve.getPoint(0)); b.position.copy(curve.getPoint(1)); g.userData.curve = curve;
}

const root = new THREE.Group(); scene.add(root);           // bounce + squash
const spin = new THREE.Group(); root.add(spin);            // drag spin
const head = new THREE.Group(); spin.add(head);            // look

// eyes: h 0 = straight tick, 1 = happy arc; open = blink squash; wink handled per eye
const V3 = (x, y) => new THREE.Vector3(x, y, 0), EL = .46;
// Eyes ALWAYS stay the logo's straight ticks (the ^ ^ arcs read as hooks/eyebrows and broke the mark).
// Happy = a squint: the tick shortens and lifts, like cheeks pushing up. Blink = shut to a dot.
// sq = discomfort squint (0..1): tick shrinks, bows (bend) and tilts. Still one stroke, so it stays the logo's eye.
function eyeCurve(h, open, sq = 0, tilt = 0, bend = 0) {
  const Lh = EL * (1 - .5 * h) * (1 - .38 * sq), L = Math.max(.001, Lh * open), up = EL - L, c = Math.cos(tilt), s = Math.sin(tilt);
  const r = (x, y) => V3(x * c - y * s, x * s + y * c + up);
  return new THREE.QuadraticBezierCurve3(r(0, L), r(bend, 0), r(0, -L));
}
const eyeL = stroke(eyeCurve(0, 1), 16), eyeR = stroke(eyeCurve(0, 1), 16);
const eyes = new THREE.Group(); eyes.add(eyeL, eyeR); head.add(eyes);
eyeL.position.copy(P(358, 390, .15)); eyeR.position.copy(P(642, 390, .15));

const nosePath = new THREE.CurvePath();
nosePath.add(new THREE.LineCurve3(P(515, 344), P(515, 542)));
nosePath.add(new THREE.QuadraticBezierCurve3(P(515, 542), P(515, 575), P(467, 575)));
const nose = stroke(nosePath, 48); head.add(nose);

// smile: depth = how far the middle dips (139 = logo), wide = width scale
// cro = crooked wince: +1 pulls the LEFT cheek up (left eye hurt), -1 the right
const smileCurve = (depth, wide, cro = 0, dn = Math.max(0, -depth) * .75) => new THREE.QuadraticBezierCurve3(P(501.5 - 156.5 * wide, 651 + dn - cro * 34), P(501.5 + cro * 16, 651 + dn + depth), P(501.5 + 156.5 * wide, 651 + dn + cro * 16));   // depth < 0 = frown, dropped clear of the nose
const smile = stroke(smileCurve(139, 1)); head.add(smile);

const inkColor = new THREE.Color('#ffffff'), _c = new THREE.Color(), _c2 = new THREE.Color();
const TINT = {   // [colour, strength]: the colour follows the EMOTION, never the part you clicked
  curious:['#FFD60A', 1], giggle:['#FFB300', 1], excited:['#FFB300', 1], boop:['#FFB300', 1],   // happy / playful = yellow
  ouchL:['#FF9500', 1], ouchR:['#FF9500', 1], uneasy:['#FF9500', 1],                              // stings / fed up = orange
  angry:['#FF3B30', 1], annoyed:['#FF3B30', 1],                                                   // spammed = red
  love:['#FF4FA3', 1],                                                                            // held / petted = pink
  sad:['#0A84FF', 1],                                                                             // shoved aside = blue
  listening:['#30D158', 1], thinking:['#30D158', 1], talking:['#30D158', 1] };                   // you ask = green, wants to work                        // eye poke
inkColor.set(opts.ink ?? '#000000'); for (const m of materials) m.color.copy(inkColor);
// hover colour per part, from the face's own palette: eyes orange, nose yellow, smile pink
const HOVER = { eyeL:'#FF9500', eyeR:'#FF9500', nose:'#FFB300', smile:'#FF4FA3' };

// ---------- state ----------
const S = {
  yaw:new Spring(0, 70, 9), pitch:new Spring(0, 70, 9), roll:new Spring(0, 50, 7),
  spinY:new Spring(0, 40, 5), spinX:new Spring(0, 40, 5),                       // drag spin, springs home
  gx:new Spring(0, 260, 22), gy:new Spring(0, 260, 22),
  nx:new Spring(0, 90, 10), sx:new Spring(0, 55, 7),
  sqY:new Spring(1, 180, 9), lift:new Spring(0, 120, 11),
  happy:new Spring(0, 90, 13), openL:new Spring(1, 300, 24), openR:new Spring(1, 300, 24),
  depth:new Spring(139, 140, 11), wide:new Spring(1, 140, 12),
  sqL:new Spring(0, 220, 16), sqR:new Spring(0, 220, 16), tiltL:new Spring(0, 160, 10), tiltR:new Spring(0, 160, 10),
  cro:new Spring(0, 140, 12), push:new Spring(0, 150, 12), nsq:new Spring(1, 120, 7), nwig:new Spring(0, 200, 8),
};
let mood = 'watch', moodT = 0;
const ptr = new THREE.Vector2(), prev = new THREE.Vector2();
let lastMove = -99, inside = true, dragging = false, dragFrom = null, dragStart = null, dragMoved = 0;
let nextBlink = 1.2, blinkT = -1, dbl = false, winkT = -9, nextGlance = 0;
const glance = new THREE.Vector2();
let talkUntil = 0, syl = 0, nextSyl = 0, typing = -99, thinkingUntil = 0, pendingReply = '';
const clock = new THREE.Clock(), now = () => clock.elapsedTime;
const setMood = m => { if (mood !== m) { mood = m; moodT = now(); } };
const blink = (d = Math.random() < .2) => { blinkT = now(); dbl = d; };
const wake = () => { if (mood === 'sleepy') { setMood('startled'); S.lift.kick(9); S.sqY.kick(-3); blink(true); } lastMove = now(); };

// ---------- per-part picking: distance from the cursor to each stroke on screen ----------
const PARTS = [['eyeL', eyeL], ['eyeR', eyeR], ['nose', nose], ['smile', smile]];
const _v = new THREE.Vector3();
let hover = null;
function pick(cx, cy) {
  scene.updateMatrixWorld();
  const B = box(), unit = B.height / (2 * halfH);
  let best = null, bd = R * unit * 1.15 + 16;                                  // stroke radius + finger slack
  for (const [name, g] of PARTS) for (let i = 0; i <= 14; i++) {
    _v.copy(g.userData.curve.getPoint(i / 14)); g.localToWorld(_v); _v.project(camera);
    const d = Math.hypot(B.left + (_v.x + 1) / 2 * B.width - cx, B.top + (1 - _v.y) / 2 * B.height - cy);
    if (d < bd) { bd = d; best = name; }
  }
  return best;
}
let streak = 0, lastClick = -9, annoyDir = 0, sadUntil = 0;
function poke(part) {
  const t = now(), eye = part === 'eyeL' || part === 'eyeR';
  streak = (t - lastClick < 1.4 ? streak : 0) + (eye ? 2 : 1); lastClick = t;
  if (streak >= 6 || mood === 'angry') {                                      // spammed: ANGRY
    setMood('angry'); S.lift.kick(-5); S.push.kick(-4); S.sqY.v = 1.1; S.sqY.kick(1); return;
  }
  if (streak >= 4) { setMood('uneasy'); S.push.kick(-3); S.lift.kick(-2); return; }   // getting fed up
  if (eye) {
    const left = part === 'eyeL';
    setMood(left ? 'ouchL' : 'ouchR');
    S.yaw.kick(left ? 1.6 : -1.6); S.pitch.kick(-1.2); S.push.kick(-6); S.roll.kick(left ? -.6 : .6);
    (left ? S.sqL : S.sqR).kick(9); (left ? S.tiltL : S.tiltR).kick(left ? 6 : -6); S.cro.kick(left ? 5 : -5);
  } else if (part === 'nose') {
    setMood('boop'); S.nsq.v = .5; S.nsq.kick(-2); S.push.kick(-9); S.pitch.kick(-1.5); S.sqL.kick(5); S.sqR.kick(5);
  } else if (part === 'smile' || streak >= 2) {
    setMood('giggle'); talkUntil = t + 1.4; S.sqY.v = .82; S.sqY.kick(-1); S.lift.kick(10); S.roll.kick(rand(-3, 3));
  } else { setMood('curious'); S.lift.kick(6); S.sqY.v = .9; S.sqY.kick(-.6); }        // first touch: 'oh, hi?'
}
// petting = hold + drag up and down; pushing = hold + shove him sideways (makes him sad for a sec)
let petFlips = 0, petTravel = 0, lastDy = 0, lastPY = 0;

const onMove = e => {
  const B = box();                                                    // cursor relative to the face's own box, capped so far-away = full glance
  const rx = Math.max(B.width / 2, reach), ry = Math.max(B.height / 2, reach);
  ptr.set(clamp((e.clientX - B.left - B.width / 2) / rx, -1.3, 1.3), clamp(-(e.clientY - B.top - B.height / 2) / ry, -1.3, 1.3));
  if (!dragging && e.target === cvs) { hover = pick(e.clientX, e.clientY); cvs.style.cursor = hover ? 'pointer' : ''; } else if (e.target !== cvs) hover = null;
  if (dragging) {
    dragMoved = Math.max(dragMoved, Math.hypot(e.clientX - dragFrom.x, e.clientY - dragFrom.y));
    const dy = e.clientY - lastPY; lastPY = e.clientY;
    if (Math.abs(dy) > 2) { if (lastDy && Math.sign(dy) !== Math.sign(lastDy)) petFlips++; lastDy = dy; petTravel += Math.abs(dy); }
    const sx = e.clientX - dragFrom.x, sy = e.clientY - dragFrom.y;
    if (Math.abs(sx) > 110 && Math.abs(sx) > 1.6 * Math.abs(sy)) { if (mood !== 'sad') { setMood('sad'); S.lift.kick(-4); } sadUntil = now() + 1.2; }
    else if (mood !== 'sad' && petFlips >= 2 && petTravel > 70) setMood('love');                // petting
    S.spinY.t = dragStart.y + (e.clientX - dragFrom.x) / 120;
    S.spinX.t = dragStart.x + (e.clientY - dragFrom.y) / 160;
  }
  const speed = ptr.distanceTo(prev); prev.copy(ptr);
  wake(); inside = true;
};
const onLeave = () => { inside = false; };
addEventListener('pointermove', onMove);
document.addEventListener('pointerleave', onLeave);
addEventListener('blur', onLeave);

cvs.addEventListener('pointerdown', e => {
  wake(); dragging = true; cvs.classList.add('drag'); cvs.setPointerCapture(e.pointerId);
  dragFrom = { x:e.clientX, y:e.clientY, t:now() }; dragStart = { x:S.spinX.v, y:S.spinY.v }; dragMoved = 0; petFlips = 0; petTravel = 0; lastDy = 0; lastPY = e.clientY;
});
cvs.addEventListener('pointerup', e => {
  dragging = false; cvs.classList.remove('drag');
  const moved = Math.hypot(e.clientX - dragFrom.x, e.clientY - dragFrom.y);
  S.spinY.t = 0; S.spinX.t = 0;                                       // let go -> springs home with wobble
  if (mood === 'love') { setMood('happy'); S.lift.kick(6); return; }  // let go of a cuddle
  if (mood === 'sad') { sadUntil = now() + 1.2; return; }             // let go after a shove: stays sad ~1 s
  if (moved < 6) poke(pick(e.clientX, e.clientY));                   // a click, not a drag: the part you hit reacts
  else if (moved > 120) { S.lift.kick(4); blink(true); }            // a big spin makes it blink it off
});
cvs.addEventListener('dblclick', e => { if (!pick(e.clientX, e.clientY)) { winkT = now(); S.roll.kick(2.5); } });   // wink only on empty space

const showReply = () => {}, hideReply = () => {};                  // the chat shows the answer; the face only talks

function resize() {
  const B = box(); if (!B.width || !B.height) return;
  renderer.setSize(B.width, B.height, false); cvs.style.width = cvs.style.height = '100%';
  const aspect = B.width / B.height;
  halfH = opts.zoom ?? Math.max(17, 13 / aspect) * Math.tan(Math.PI / 12);     // same framing as before: face ~40% of the short side
  Object.assign(camera, { top:halfH, bottom:-halfH, left:-halfH * aspect, right:halfH * aspect });
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize); resize();
const sizeWatch = new ResizeObserver(resize); sizeWatch.observe(host);

// ---------- loop ----------
let lastT = 0, quietAt = 0;
function frame() {
  const t = clock.getElapsedTime(), real = Math.min(t - lastT, .25); lastT = t;
  const idleFor = t - lastMove, inMood = t - moodT, isTyping = t - typing < 1.2;

  // mood machine
  if (mood === 'startled' && inMood > .7) setMood('watch');
  if (mood === 'giggle' && inMood > 1.6) setMood('happy');
  if ((mood === 'ouchL' || mood === 'ouchR') && inMood > 1.4) setMood('watch');
  if (mood === 'boop' && inMood > 1.1) setMood('happy');
  if (mood === 'annoyed' && inMood > 2.4) setMood('watch');
  if (mood === 'curious' && inMood > .9) setMood('happy');
  if (mood === 'uneasy' && t - lastClick > 1.3) setMood('watch');
  if (mood === 'angry' && t - lastClick > 2.4) { setMood('watch'); streak = 0; }
  if (mood === 'sad' && !dragging && t > sadUntil) setMood('watch');
  if (mood === 'excited' && inMood > .9) setMood('happy');
  if (dragging && dragMoved < 8 && t - dragFrom.t > .5 && mood !== 'love' && mood !== 'sad') { setMood('love'); S.lift.kick(5); }   // press + hold = love
  if (mood === 'love' && !dragging) setMood('happy');
  if (mood === 'thinking' && t > thinkingUntil) { setMood('talking'); talkUntil = t + 1.2 + Math.min(pendingReply.length, 120) * .045; showReply(pendingReply); }
  if (mood === 'talking' && t > talkUntil) setMood('happy');
  const busy = ['giggle','startled','sleepy','thinking','talking','ouchL','ouchR','boop','annoyed','excited','love','curious','uneasy','angry','sad'].includes(mood);
  if (!busy) {
    if (isTyping) setMood('listening');
    else if (!inside || idleFor > 1.2) setMood('rest');
    else setMood('watch');
  }
  if (mood === 'talking' && t > talkUntil + 2.5) hideReply();
  if (mood !== 'talking' && mood !== 'thinking' && t > talkUntil + 3) hideReply();

  // gaze
  let lx = ptr.x, ly = ptr.y;
  if (mood === 'idle' || mood === 'sleepy' || mood === 'lonely') {
    if (t > nextGlance) {
      const far = mood === 'lonely';
      glance.set(Math.random() < (far ? .1 : .35) ? 0 : rand(-1, 1) * (far ? 1.1 : .9), Math.random() < .35 ? 0 : rand(-.6, .5));
      nextGlance = t + (far ? rand(.6, 1.4) : rand(1.2, 3.2));
      if (Math.abs(glance.x - S.gx.t) > .8) blink(false);
    }
    lx = glance.x; ly = glance.y;
    if (mood === 'sleepy') { lx *= .2; ly = -.5; }
  }
  if (mood === 'listening') { lx = 0; ly = -.85; }                                // looks down at the text box
  if (mood === 'thinking') { lx = .55 + Math.sin(t * 9) * .25; ly = .7; }        // eyes up and darting
  if (mood === 'talking' || mood === 'rest') { lx = 0; ly = 0; }                // talks to you / rest = dead centre
  if (mood === 'ouchL') { lx = .4; ly = -.2; }                                  // looks away from the poked side
  if (mood === 'ouchR') { lx = -.4; ly = -.2; }
  if (mood === 'boop') { lx = 0; ly = -.6; }                                     // looks down at its nose
  if (mood === 'annoyed') { lx = annoyDir * .7; ly = .15; }
  if (mood === 'angry') { lx = 0; ly = .05; }                                  // glares straight at you
  if (mood === 'sad') { lx = 0; ly = -.55; }                                   // looks down                     // turns away, won't look at you
  S.gx.t = lx; S.gy.t = ly;
  S.yaw.t = lx * .5; S.pitch.t = -ly * .38;
  S.roll.t = -S.yaw.vel * .04 + (mood === 'sleepy' ? .18 : mood === 'thinking' ? -.12 : mood === 'happy' ? Math.sin(t * 2) * .05 : 0);

  // expression
  const happy = ['happy','giggle','excited','love','curious'].includes(mood) || (mood === 'talking' && inMood < .3) ? 1 : 0;
  S.happy.t = happy;
  const calm = !busy || mood === 'happy';
  S.depth.t = { startled:30, sleepy:70, lonely:25, thinking:60, listening:95, ouchL:30, ouchR:30, boop:45, annoyed:2, love:185, excited:195, curious:160, uneasy:22, angry:-80, sad:-55 }[mood]
              ?? (hover === 'smile' && calm ? 190 : happy ? 168 : 139);
  S.wide.t  = { startled:.55, sleepy:.8, lonely:.8, thinking:.6, ouchL:.85, ouchR:.85, boop:.5, annoyed:.72, love:1.12, excited:1.16, curious:1.04, uneasy:.86, angry:.76, sad:.74 }[mood]
              ?? (hover === 'smile' && calm ? 1.15 : happy ? 1.08 : 1);
  S.cro.t   = mood === 'ouchL' ? 1 : mood === 'ouchR' ? -1 : mood === 'annoyed' ? -annoyDir * .35 : 0;
  S.sqL.t   = mood === 'ouchL' ? 1 : mood === 'angry' ? .5 : mood === 'uneasy' ? .3 : mood === 'boop' ? .75 : mood === 'annoyed' ? .45 : hover === 'eyeL' && !busy ? .35 : 0;
  S.sqR.t   = mood === 'ouchR' ? 1 : mood === 'angry' ? .5 : mood === 'uneasy' ? .3 : mood === 'boop' ? .75 : mood === 'annoyed' ? .45 : hover === 'eyeR' && !busy ? .35 : 0;
  S.tiltL.t = mood === 'angry' ? .45 : mood === 'uneasy' ? .14 : mood === 'sad' ? -.32 : mood === 'ouchL' ? .5 : mood === 'annoyed' ? -.18 : 0;
  S.tiltR.t = mood === 'angry' ? -.45 : mood === 'uneasy' ? -.14 : mood === 'sad' ? .32 : mood === 'ouchR' ? -.5 : mood === 'annoyed' ? .18 : 0;
  S.push.t  = 0; S.nsq.t = 1;
  S.nwig.t  = hover === 'nose' && !busy ? Math.sin(t * 16) * .06 : 0;            // sniff
  let open = mood === 'startled' ? 1.25 : mood === 'sleepy' ? .06 + Math.max(0, Math.sin(t * .7)) * .14 : mood === 'listening' ? .8 : mood === 'annoyed' ? .8 : mood === 'sad' ? .72 : mood === 'angry' ? .92 : 1;
  if (t > nextBlink) { if (mood === 'watch') blink(); nextBlink = t + rand(2, 6); }   // blinks only while you're moving it
  if (blinkT >= 0) { const b = t - blinkT; if (b < .16 || (dbl && b > .24 && b < .4)) open = .05; if (b > .5) blinkT = -1; }
  S.openL.t = mood === 'ouchR' ? 1.3 : open; S.openR.t = t - winkT < .35 ? .05 : mood === 'ouchL' ? 1.3 : open;   // healthy eye goes wide

  // talking syllables (also chatter on giggle)
  if (t < talkUntil && t > nextSyl) { syl = rand(.15, 1); nextSyl = t + rand(.06, .14); }
  const talk = t < talkUntil ? syl * 70 : 0;

  // breathing / nodding while you type
  const breath = Math.sin(t * (mood === 'sleepy' ? 1.1 : 1.9));
  S.sqY.t = 1;
  S.lift.t = mood === 'love' ? .6 + Math.sin(t * 5) * .5 : mood === 'sad' ? -.9 : mood === 'angry' ? -.2 + Math.max(0, Math.sin(t * 7)) * .35 : 0;   // sad droops, angry huffs                 // cuddled: floats + bobs

  for (let n = Math.max(1, Math.ceil(real * 120)), i = 0; i < n; i++) for (const s of Object.values(S)) s.step(real / n || 1 / 60);
  S.nx.t = S.yaw.v; S.sx.t = S.yaw.v;

  // resting on the exact logo with every spring home: nothing changes, so stop drawing until something does
  const home = mood === 'rest' && !dragging && t >= talkUntil && Object.values(S).every(s => Math.abs(s.vel) < .002 && Math.abs(s.t - s.v) < .002);
  if (!home) quietAt = t; else if (t - quietAt > 2) return;

  const tremble = (mood === 'angry' ? .075 : mood === 'uneasy' ? .03 : 0) * Math.sin(t * 46);
  head.position.set(S.gx.v * .55 * gz + (mood === 'love' ? Math.sin(t * 3.2) * .14 : 0) + tremble, S.gy.v * .4 * gz, 0); head.rotation.set(0, 0, 0);
  const tint = TINT[mood];                                                       // tint in fast, fade back to ink slower
  if (tint) _c.copy(inkColor).lerp(_c2.set(tint[0]), tint[1]); else _c.copy(inkColor);
  for (const [name, g] of PARTS) {                                               // a hovered part wears its own colour while the face is calm
    const own = hover === name && calm && !tint;
    g.userData.material.color.lerp(own ? _c2.set(HOVER[name]) : _c, 1 - Math.exp(-real * (tint || own ? 12 : 3)));
  }
  spin.position.set(S.spinY.v * .9, -S.spinX.v * .9, 0);                                      // drag = rubber-band pull, springs back
  root.position.y = S.lift.v * .12;
  nose.scale.y = S.nsq.v; nose.rotation.z = S.nwig.v;
  nose.position.y = (1 - S.nsq.v) * .72;                                          // squash about the nose's own middle
  const shrink = 1 + S.push.v * .035;                                                         // flinch = shrinks back
  root.scale.set(shrink / Math.sqrt(S.sqY.v), shrink * S.sqY.v, 1);
  eyes.position.set(0, 0, 0);
  nose.position.x = S.gx.v * .1 * gz;                                                             // ref: nose leads the look a touch (sideways only)
  smile.position.x = 0;
  const h = clamp(S.happy.v, 0, 1);
  const sqL = clamp(S.sqL.v, 0, 1.2), sqR = clamp(S.sqR.v, 0, 1.2), shake = Math.sin(t * 57) * .07;   // tremble while it hurts
  restroke(eyeL, eyeCurve(h, Math.max(.02, S.openL.v), sqL, S.tiltL.v + shake * sqL * (mood === 'ouchL'), -.13 * sqL));
  restroke(eyeR, eyeCurve(t - winkT < .35 ? 0 : h, Math.max(.02, S.openR.v), sqR, S.tiltR.v + shake * sqR * (mood === 'ouchR'), .13 * sqR));
  restroke(smile, smileCurve(S.depth.v + talk, S.wide.v, S.cro.v));
  renderer.render(scene, camera);
}

// draw only while it is on screen and the tab is visible
let seen = true, running = false;
const run = () => { const want = seen && !document.hidden; if (want !== running) { running = want; renderer.setAnimationLoop(want ? frame : null); } };
const seeWatch = new IntersectionObserver(es => { seen = es[es.length - 1].isIntersecting; run(); }); seeWatch.observe(host);
document.addEventListener('visibilitychange', run); run();

return {
  /** green, eyes up and darting, until reply() */
  thinking() { wake(); setMood('thinking'); thinkingUntil = Infinity; },
  /** the answer is in: talk for a moment (longer for a longer answer), then back to the logo */
  reply(length = 60) { pendingReply = 'x'.repeat(Math.max(0, Math.min(length, 120))); thinkingUntil = 0; if (mood !== 'thinking') setMood('thinking'); },
  /** a keystroke in the composer: it listens, nodding */
  typing() { wake(); typing = now(); S.pitch.kick(.9); S.gx.kick(rand(-1, 1)); },
  feel(m) { wake(); if (m === 'angry') { streak = 6; lastClick = now(); } setMood(m); },
  setInk(c) { inkColor.set(c); },
  mood: () => mood,
  frame,
  destroy() {
    renderer.setAnimationLoop(null); running = false;
    removeEventListener('pointermove', onMove); document.removeEventListener('pointerleave', onLeave); removeEventListener('blur', onLeave);
    removeEventListener('resize', resize); document.removeEventListener('visibilitychange', run);
    sizeWatch.disconnect(); seeWatch.disconnect();
    scene.traverse(o => o.geometry?.dispose()); for (const m of materials) m.dispose();
    renderer.dispose(); renderer.forceContextLoss(); cvs.remove();
  },
};
}
