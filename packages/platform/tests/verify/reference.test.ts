// The reference models (design/verify 3.2) against goldens computed
// independently: each golden was printed by the `python3 -c` command pasted
// beside it, a transcription of the AOSP source, Apple's formula or the
// UIKit decode, never of the model. Java `float` steps are emulated with
// struct, so the Android goldens hold to the last bit.
//
// Goldens hold within 1e-6 relative; integer results (AOSP truncates and
// rounds to whole pixels and milliseconds) exactly.
import { describe, expect, it } from 'vitest';
import * as android from './reference/android-scroll.mjs';
import {
  GRADES,
  validateModel,
  type ReferenceModel,
} from './reference/provenance.mjs';
import * as springs from './reference/springs.mjs';
import * as uikit from './reference/uikit-scroll.mjs';
import { frameTimes, script } from './traces/scripts.mjs';

function near(actual: number, golden: number) {
  const within = Math.max(1e-6 * Math.abs(golden), 1e-12);
  expect(
    Math.abs(actual - golden),
    `${actual} against the golden ${golden}`,
  ).toBeLessThanOrEqual(within);
}

describe('provenance', () => {
  const models: ReferenceModel[] = [
    uikit.model,
    uikit.noBounceModel,
    springs.model,
    android.model,
  ];

  it('every exported model has a grade and at least one cite, and so has each component', () => {
    for (const m of models) {
      expect(validateModel(m), m.id).toEqual([]);
      expect(GRADES).toContain(m.provenance.grade);
      expect(m.provenance.cite.length).toBeGreaterThan(0);
      for (const [id, p] of Object.entries(m.components)) {
        expect(GRADES, `${m.id} ${id}`).toContain(p.grade);
        expect(p.cite.length, `${m.id} ${id}`).toBeGreaterThan(0);
      }
    }
  });

  it('model ids are unique', () => {
    const ids = models.map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('uikit-scroll', () => {
  it('projects 1000 pt/s to 499 pt (WWDC 2018 "Designing Fluid Interfaces")', () => {
    // python3 -c "print(1000/1000*0.998/(1-0.998))"
    // 498.99999999999955
    near(uikit.projection(1000), 498.99999999999955);
    // python3 -c "import math; print((1-0.01)/abs(math.log(0.998)))"
    // 494.50483483479024 (the decode's target for 1 u/ms: sign (|v| - 0.01) / |ln r|)
    near(uikit.projectedDistance(1), 494.50483483479024);
    expect(uikit.projectedDistance(0.005)).toBe(0);
  });

  it('stretches 0.3548 d at x = d (rubber band, c = 0.55)', () => {
    // python3 -c "d=800; print((1-1/(d*0.55/d+1))*d, (1-1/(d*0.55/d+1)))"
    // 283.8709677419355 0.3548387096774194
    near(uikit.rubberBand(800, 800), 283.8709677419355);
    near(uikit.rubberBand(800, 800) / 800, 0.3548387096774194);
    // python3 -c "d=800; x=200; print((1-1/(x*0.55/d+1))*d)"
    // 96.70329670329672
    near(uikit.rubberBand(200, 800), 96.70329670329672);
    near(uikit.rubberBand(-200, 800), -96.70329670329672);
    near(uikit.unrubberBand(96.70329670329672, 800), 200);
  });

  it('decelerates as the decode steps it, for any frame split', () => {
    // python3 -c '
    // # decode step: dx = v r (1 - r^dt) / (1 - r), v *= r^dt; r = 0.998, v = 2 u/ms, 60 frames of 1000/60 ms, then 7 uneven frames summing to 100 ms
    // r = 0.998
    // def run(v, dts):
    //     x = 0.0
    //     for dt in dts: x += v * r * (1 - r ** dt) / (1 - r); v *= r ** dt
    //     return x, v
    // print(run(2.0, [1000 / 60] * 60), run(2.0, [10, 20, 5, 15, 30, 8, 12]))'
    // (863.2056065982094, 0.2701290448933666) (181.070328920949, 1.6371336093768556)
    const second = uikit.decelerate(2, 1000);
    near(second.distance, 863.2056065982094);
    near(second.velocity, 0.2701290448933666);
    const tenth = uikit.decelerate(2, 100);
    near(tenth.distance, 181.070328920949);
    near(tenth.velocity, 1.6371336093768556);
  });

  it('bounces as the decode steps it: 0.99 per ms with the carried velocity', () => {
    // python3 -c '
    // # decode bounce step: over = 0.99^dt over + v r 0.99^dt (1 - r^dt) / (1 - r), v *= r^dt 0.99^dt; over -50, v -1 u/ms, 18 frames of 1000/60 ms (300 ms)
    // r = 0.998; o, v = -50.0, -1.0
    // for _ in range(18): k = 0.99 ** (1000 / 60); o = k * o + v * r * k * (1 - r ** (1000 / 60)) / (1 - r); v *= r ** (1000 / 60) * k
    // print(o, v)'
    // -13.501324855410058 -0.026898048075602855
    const b = uikit.bounce(-50, -1, 300);
    near(b.over, -13.501324855410058);
    near(b.velocity, -0.026898048075602855);
  });

  it('a short flick comes to rest where the decode puts it, one frame early (the hand-off)', () => {
    // The script: down at 600, up at 460 (-1.2 u/ms), from offset 1000, so
    // the release is at 1140; at 60 Hz it arrives on the 133.33 ms frame.
    // python3 -c "import math; r=0.998; F=1000/60; print(1140+r/(1-r)*(1.2-0.01), 400/3-F+math.log(0.01/1.2)/math.log(r))"
    // 1733.8099999999995 2508.017993472078
    const s = script('short-flick');
    const ref = uikit.simulate(s, {
      hz: 60,
      frames: frameTimes({ hz: 60, drops: null }, 5000),
    });
    near(ref.rest, 1733.8099999999995);
    near(ref.restAt, 2508.017993472078);
    expect(ref.gated).toBe(true);
  });

  it('a long flick from the top rests at the decode projection from its release', () => {
    // down at 700, up at 100 (-4 u/ms) from offset 0: release at 600, on the 150 ms frame.
    // python3 -c "import math; r=0.998; F=1000/60; print(600+r/(1-r)*(4-0.01), 150-F+math.log(0.01/4)/math.log(r))"
    // 2591.0099999999984 3126.068875036499
    const ref = uikit.simulate(script('long-flick'), {
      hz: 60,
      frames: frameTimes({ hz: 60, drops: null }, 5000),
    });
    near(ref.rest, 2591.0099999999984);
    near(ref.restAt, 3126.068875036499);
  });
});

describe('springs', () => {
  it("converts SwiftUI's forms as the documentation's worked examples", () => {
    // python3 -c '
    // import math
    // # Spring(duration: 0.5, bounce: 0.3), mass 1: stiffness (2 pi / 0.5)^2, damping 2 sqrt(k) (1 - 0.3)
    // k = (2 * math.pi / 0.5) ** 2; print(k, 2 * math.sqrt(k) * (1 - 0.3))
    // # Spring(mass: 1, stiffness: 100, damping: 10): duration 2 pi / sqrt(k / m), bounce 1 - c / (2 sqrt(k m))
    // print(2 * math.pi / math.sqrt(100), 1 - 10 / (2 * math.sqrt(100)))
    // # springDampingFraction(bounce:): bounce < 0 ? 1 / (bounce + 1) : 1 - bounce
    // print([1 / (b + 1) if b < 0 else 1 - b for b in (-0.5, 0, 0.15, 0.3)])'
    // 157.91367041742973 17.59291886010284
    // 0.6283185307179586 0.5
    // [2.0, 1, 0.85, 0.7]
    const p = springs.physics({ duration: 0.5, bounce: 0.3 });
    expect(p.mass).toBe(1);
    near(p.stiffness, 157.91367041742973);
    near(p.damping, 17.59291886010284);
    const back = springs.durationAndBounce({
      mass: 1,
      stiffness: 100,
      damping: 10,
    });
    near(back.duration, 0.6283185307179586);
    near(back.bounce, 0.5);
    const fractions = [-0.5, 0, 0.15, 0.3].map(springs.dampingFraction);
    [2.0, 1, 0.85, 0.7].forEach((golden, i) => near(fractions[i]!, golden));
    // The documentation's rounding: (1.0, 157.9, 17.6) and (0.63, 0.5).
    expect(p.stiffness.toFixed(1)).toBe('157.9');
    expect(p.damping.toFixed(1)).toBe('17.6');
    expect(back.duration.toFixed(2)).toBe('0.63');
  });

  it('the oscillator matches a numeric integration, under-, critically and over-damped, with velocity', () => {
    // python3 -c '
    // import math
    // # x" = -k (x - to) - c x\x27 from x = 0, v = 0 (to = 400), RK4 at 1e-5 s: x at 50, 100, 250, 500 ms
    // def run(k, c, to=400.0, v=0.0, h=1e-5):
    //     x, out, n = 0.0, [], 0
    //     acc = lambda x, v: -k * (x - to) - c * v
    //     for ms in (50, 100, 250, 500):
    //         while n < ms * 100:
    //             a1 = acc(x, v); a2 = acc(x + h / 2 * v, v + h / 2 * a1); a3 = acc(x + h / 2 * (v + h / 2 * a1), v + h / 2 * a2)
    //             a4 = acc(x + h * (v + h / 2 * a2), v + h * a3)
    //             x += h * (v + h / 6 * (a1 + a2 + a3)); v += h / 6 * (a1 + 2 * a2 + 2 * a3 + a4); n += 1
    //         out.append(round(x, 9))
    //     return out
    // w = 2 * math.pi / 0.5
    // print("bouncy", run(w * w, 2 * w * 0.7))
    // print("smooth", run(w * w, 2 * w * 1.0))
    // print("over", run(w * w, 2 * w * 2.0))
    // print("velocity", run(w * w, 2 * w * 0.85, v=-1500.0))'
    // bouncy [58.286005414, 169.32084923, 393.634996389, 405.799368646]
    // smooth [52.524582144, 143.095822588, 328.410221434, 394.559627414]
    // over [38.799089368, 92.544603641, 214.291069832, 319.970550142]
    // velocity [12.116487716, 107.377095805, 342.172633464, 402.589867421]
    const cases: [object, number, number[]][] = [
      [
        { duration: 0.5, bounce: 0.3 },
        0,
        [58.286005414, 169.32084923, 393.634996389, 405.799368646],
      ],
      [
        { duration: 0.5, bounce: 0 },
        0,
        [52.524582144, 143.095822588, 328.410221434, 394.559627414],
      ],
      [
        { duration: 0.5, bounce: -0.5 },
        0,
        [38.799089368, 92.544603641, 214.291069832, 319.970550142],
      ],
      [
        { duration: 0.5, bounce: 0.15 },
        -1500,
        [12.116487716, 107.377095805, 342.172633464, 402.589867421],
      ],
    ];
    for (const [form, velocity, goldens] of cases) {
      const p = springs.physics(form);
      [50, 100, 250, 500].forEach((ms, i) =>
        near(
          springs.oscillate(p, { from: 0, to: 400, velocity }, ms / 1000).value,
          goldens[i]!,
        ),
      );
    }
  });
});

describe('android-scroll', () => {
  // python3 -c '
  // import struct
  // f = lambda x: struct.unpack("f", struct.pack("f", x))[0]
  // P1 = f(f(0.5) * f(0.35)); P2 = f(1 - f(1 * f(1 - f(0.35))))
  // pos = [0.0] * 101; tim = [0.0] * 101; xmin = ymin = 0.0
  // for i in range(100):
  //     a = f(i / 100); xmax = ymax = 1.0
  //     while True:
  //         x = f(xmin + f(f(xmax - xmin) / 2)); c = f(f(3 * x) * f(1 - x))
  //         tx = f(f(c * f(f(f(1 - x) * P1) + f(x * P2))) + f(f(x * x) * x))
  //         if abs(f(tx - a)) < 1e-5: break
  //         if tx > a: xmax = x
  //         else: xmin = x
  //     pos[i] = f(f(c * f(f(f(1 - x) * 0.5) + x)) + f(f(x * x) * x))
  //     while True:
  //         y = f(ymin + f(f(ymax - ymin) / 2)); c = f(f(3 * y) * f(1 - y))
  //         dy = f(f(c * f(f(f(1 - y) * 0.5) + y)) + f(f(y * y) * y))
  //         if abs(f(dy - a)) < 1e-5: break
  //         if dy > a: ymax = y
  //         else: ymin = y
  //     tim[i] = f(f(c * f(f(f(1 - y) * P1) + f(y * P2))) + f(f(y * y) * y))
  // print(P1, P2, pos[1], pos[10], pos[50], pos[99], tim[1], tim[50], tim[99])'
  // 0.17499999701976776 0.3500000238418579 0.028560999780893326 0.27400246262550354 0.8584111928939819 0.9999603033065796 0.003500888589769602 0.20223011076450348 0.8480820059776306
  it('builds the spline tables as the static block does', () => {
    near(android.constants.P1, 0.17499999701976776);
    near(android.constants.P2, 0.3500000238418579);
    const P = android.SPLINE_POSITION;
    const T = android.SPLINE_TIME;
    near(P[1]!, 0.028560999780893326);
    near(P[10]!, 0.27400246262550354);
    near(P[50]!, 0.8584111928939819);
    near(P[99]!, 0.9999603033065796);
    near(T[1]!, 0.003500888589769602);
    near(T[50]!, 0.20223011076450348);
    near(T[99]!, 0.8480820059776306);
    expect(P[100]).toBe(1);
    expect(T[100]).toBe(1);
  });

  it('flings 2000 dp/s 647.40 dp in 924.86 ms at density 1', () => {
    // python3 -c '
    // import struct, math
    // f = lambda x: struct.unpack("f", struct.pack("f", x))[0]
    // D = f(math.log(0.78) / math.log(0.9)); coeff = f(f(f(f(9.80665) * f(39.37)) * f(1 * 160.0)) * f(0.84))
    // l = math.log(f(f(f(0.35) * 2000) / f(f(0.015) * coeff)))
    // print(D, coeff, f(f(0.015) * coeff) * math.exp(D / (D - 1.0) * l), 1000.0 * math.exp(l / (D - 1.0)), int(1000.0 * math.exp(l / (D - 1.0))))'
    // 2.358201742172241 51890.19921875 647.3988009342082 924.8554391780926 924
    near(android.constants.DECELERATION_RATE, 2.358201742172241);
    near(android.physicalCoeff(1), 51890.19921875);
    near(android.splineFlingDistance(2000), 647.3988009342082);
    near(android.splineFlingDurationMs(2000), 924.8554391780926);
    expect(android.getSplineFlingDuration(2000)).toBe(924);
    // In double throughout, as design/verify 3.2 quotes it:
    // python3 -c "import math; D=math.log(0.78)/math.log(0.9); c=9.80665*39.37*160*0.84; l=math.log(0.35*2000/(0.015*c)); print(0.015*c*math.exp(D/(D-1)*l), 1000*math.exp(l/(D-1)))"
    // 647.3987783959533 924.8553977085047
    expect(android.splineFlingDistance(2000).toFixed(2)).toBe('647.40');
    expect(android.splineFlingDurationMs(2000).toFixed(2)).toBe('924.86');
  });

  it('runs the fling spline as update() does, and shortens a clamped one', () => {
    // python3 -c '
    // import struct, math
    // f = lambda x: struct.unpack("f", struct.pack("f", x))[0]
    // P1 = f(f(0.5) * f(0.35)); P2 = f(1 - f(1 * f(1 - f(0.35))))
    // pos = [0.0] * 101; xmin = 0.0
    // for i in range(100):
    //     a = f(i / 100); xmax = 1.0
    //     while True:
    //         x = f(xmin + f(f(xmax - xmin) / 2)); c = f(f(3 * x) * f(1 - x))
    //         tx = f(f(c * f(f(f(1 - x) * P1) + f(x * P2))) + f(f(x * x) * x))
    //         if abs(f(tx - a)) < 1e-5: break
    //         if tx > a: xmax = x
    //         else: xmin = x
    //     pos[i] = f(f(c * f(f(f(1 - x) * 0.5) + x)) + f(f(x * x) * x))
    // pos[100] = 1.0
    // D = f(math.log(0.78) / math.log(0.9)); coeff = f(f(f(f(9.80665) * f(39.37)) * f(160.0)) * f(0.84))
    // l = math.log(f(f(f(0.35) * 2000) / f(f(0.015) * coeff)))
    // dur = int(1000.0 * math.exp(l / (D - 1.0))); dist = int(f(f(0.015) * coeff) * math.exp(D / (D - 1.0) * l))
    // def at(ms):
    //     t = f(ms / dur); i = int(f(100 * t)); dc = 1.0
    //     if i < 100:
    //         ti = f(i / 100); ts = f((i + 1) / 100); vc = f(f(pos[i + 1] - pos[i]) / f(ts - ti)); dc = f(pos[i] + f(f(t - ti) * vc))
    //     return math.floor(f(dc * dist) + 0.5)
    // print(dur, dist, [at(ms) for ms in (1, 16, 100, 500, 924)])'
    // 924 647 [2, 32, 191, 573, 647]
    const s = android.fling(0, 2000, 0, 100_000);
    expect(s.duration).toBe(924);
    expect(s.splineDistance).toBe(647);
    expect(
      [1, 16, 100, 500, 924].map((ms) => android.positionAt(s, ms)),
    ).toEqual([2, 32, 191, 573, 647]);
    expect(android.positionAt(s, 925)).toBeNull();

    // python3 -c '
    // import struct
    // f = lambda x: struct.unpack("f", struct.pack("f", x))[0]
    // P1 = f(f(0.5) * f(0.35)); P2 = f(1 - f(1 * f(1 - f(0.35))))
    // tim = [0.0] * 101; ymin = 0.0
    // for i in range(100):
    //     a = f(i / 100); ymax = 1.0
    //     while True:
    //         y = f(ymin + f(f(ymax - ymin) / 2)); c = f(f(3 * y) * f(1 - y))
    //         dy = f(f(c * f(f(f(1 - y) * 0.5) + y)) + f(f(y * y) * y))
    //         if abs(f(dy - a)) < 1e-5: break
    //         if dy > a: ymax = y
    //         else: ymin = y
    //     tim[i] = f(f(c * f(f(f(1 - y) * P1) + f(y * P2))) + f(f(y * y) * y))
    // tim[100] = 1.0
    // # fling(0, 2000, 0, 300): the spline ends at 647, clamped to 300 (adjustDuration)
    // x = f(abs(f(300 / 647))); i = int(f(100 * x)); ti = f(i / 100); ts = f((i + 1) / 100)
    // coef = f(tim[i] + f(f(f(x - ti) / f(ts - ti)) * f(tim[i + 1] - tim[i])))
    // print(i, coef, int(f(924 * coef)))'
    // 46 0.1836029291152954 169
    const clamped = android.fling(0, 2000, 0, 300);
    expect(clamped.final).toBe(300);
    expect(clamped.duration).toBe(169);
  });

  it('springs back (CUBIC) and runs out past an edge (BALLISTIC)', () => {
    // python3 -c '
    // import struct, math
    // f = lambda x: struct.unpack("f", struct.pack("f", x))[0]
    // # springBack(-100, 0, 1000): CUBIC to 0, deceleration +GRAVITY
    // start, end = -100, 0; delta = start - end; g = f(2000.0)
    // dur = int(1000.0 * math.sqrt(-2.0 * delta / g)); over = abs(delta)
    // t = f(100 / dur); t2 = f(t * t)
    // print(dur, start + math.floor(f(f(1 * over) * f(f(3 * t2) - f(f(2 * t) * t2))) + 0.5))
    // # fling(1010, 3000, 0, 1000, over 100): startAfterEdge -> startBounceAfterEdge(1010, 1000, 3000)
    // v = 3000; dec = -g; s, e = 1010, 1000
    // toApex = f(-v / dec); vsq = f(f(v) * v); dApex = f(f(vsq / 2) / abs(dec)); dEdge = f(abs(e - s))
    // total = f(math.sqrt(2.0 * f(dApex + dEdge) / abs(dec))); startTime = -int(f(1000 * f(total - toApex))); vel = int(f(-dec * total))
    // vsq = f(f(vel) * vel); d = f(vsq / f(2 * abs(dec)))
    // if d > 100: dec = f(f(-1 * vsq) / f(2 * 100)); d = 100
    // final = e + int(d); duration = -int(f(f(1000 * vel) / dec))
    // t = f((50 - startTime) / 1000)
    // print(vel, final, duration, dec, startTime, e + math.floor(f(f(vel * t) + f(f(f(dec * t) * t) / 2)) + 0.5))'
    // 316 -76
    // 3006 1100 66 -45180.1796875 -3 1096
    const back = android.springback(-100, 0, 1000)!;
    expect(back.duration).toBe(316);
    expect(android.positionAt(back, 100)).toBe(-76);
    expect(android.springback(500, 0, 1000)).toBeNull();
    const edge = android.edgeBounce(1010, 3000, 0, 1000, 100);
    expect(edge.velocity).toBe(3006);
    expect(edge.final).toBe(1100);
    expect(edge.duration).toBe(66);
    near(edge.deceleration, -45180.1796875);
    expect(edge.startTime).toBe(-3);
    expect(android.positionAt(edge, 50)).toBe(1096);
  });

  it("stretches as EdgeEffect's spring does", () => {
    // python3 -c '
    // import struct, math
    // f = lambda x: struct.unpack("f", struct.pack("f", x))[0]
    // # dampStretchVector(0.5f)
    // o = f(0.5); lin = f(f(0.016) * o); sc = math.e / f(0.33)
    // print(f(lin + f(0.016) * (1 - math.exp(-o * sc))))
    // # onAbsorb(3000): mVelocity = velocity * 13f
    // print(f(3000 * f(13.0)))
    // # updateSpring() 16 ms after mDistance = 0.1f, mVelocity = 0, mHeight = 1000
    // D, V, H = f(0.1), 0.0, 1000.0; dt = f(16 / f(1000.0)); w, z = 24.657, 0.98
    // wd = w * math.sqrt(1 - z * z); cc = f(D * H); sc = (1 / wd) * (z * w * D * H + V); e = math.pow(math.e, -z * w * dt)
    // d = e * (cc * math.cos(wd * dt) + sc * math.sin(wd * dt))
    // v = d * (-w) * z + e * (-wd * cc * math.sin(wd * dt) + wd * sc * math.cos(wd * dt))
    // print(f(f(d) / H), f(v))'
    // 0.023739727213978767
    // 39000.0
    // 0.09396365284919739 -660.1559448242188
    near(android.dampStretchVector(0.5), 0.023739727213978767);
    near(android.dampStretchVector(-0.5), -0.023739727213978767);
    near(android.absorbVelocity(3000), 39000.0);
    const step = android.stretchStep(Math.fround(0.1), 0, 1000, 16);
    near(step.distance, 0.09396365284919739);
    near(step.velocity, -660.1559448242188);
  });
});
