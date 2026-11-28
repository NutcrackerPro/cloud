/* Runs Argon2id off the main thread so the interface stays smooth while a key is derived.
   Classic worker script: loads the vendored hash-wasm build (MIT, integrity-checked from npm). */
importScripts('../../vendor/argon2.umd.min.js');

self.onmessage = async (event) => {
  const { id, password, salt, m, t, p } = event.data;
  try {
    const out = await self.hashwasm.argon2id({
      password, salt, parallelism: p, iterations: t, memorySize: m, hashLength: 32, outputType: 'binary',
    });
    self.postMessage({ id, ok: true, out }, [out.buffer]);
  } catch (err) {
    self.postMessage({ id, ok: false, error: String((err && err.message) || err) });
  }
};
