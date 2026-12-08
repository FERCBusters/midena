// Whether work on hostile text grows in step with the text. Each recipe is
// run at a quarter of the largest accepted size and at the full size, timed
// in this process's CPU time: quadratic work takes about sixteen times as
// long at the full size, linear work about four times. A ratio check stays
// meaningful under coverage instrumentation and a busy machine, where a
// fixed limit on one run does not.

const QUARTER = 4;
// Above this growth the work is worse than linear (linear is about 4).
const MAX_GROWTH = 9;
// Runs this quick are linear enough whatever their ratio; timer noise
// dominates them.
const NOISE_MS = 150;
// Measurements a check may take before it decides.
const ATTEMPTS = 3;

function cpuMs(work) {
  const start = process.cpuUsage();
  work();
  const spent = process.cpuUsage(start);
  return (spent.user + spent.system) / 1000;
}

// `make(size)` builds the input for a size; `work(input)` is the code under
// test. Returns the timings so callers can report them.
export function assertLinear(assert, make, work, largest, label = "") {
  const small = make(Math.floor(largest / QUARTER));
  const large = make(largest);
  assert.ok(large.length <= largest, `${label}: input exceeds the limit`);
  // Warm up the code paths so the first measurement is not the JIT's.
  work(small);
  // A busy machine (a collection landing in one run) can stretch a single
  // timing; linear work comes within bounds again on a second or third
  // measurement, and worse-than-linear work never does.
  let smallMs = 0;
  let largeMs = 0;
  let growth = Infinity;
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    smallMs = Math.max(
      cpuMs(() => work(small)),
      1,
    );
    largeMs = cpuMs(() => work(large));
    growth = largeMs / smallMs;
    if (largeMs < NOISE_MS || growth < MAX_GROWTH) break;
  }
  assert.ok(
    largeMs < NOISE_MS || growth < MAX_GROWTH,
    `${label}: ${smallMs.toFixed(0)} ms at ${small.length}, ${largeMs.toFixed(0)} ms at ${large.length} (×${growth.toFixed(1)})`,
  );
  return { smallMs, largeMs, growth };
}
