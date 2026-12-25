// Stages the worker through the repository's own build (patch checked by its sha256), unsigned, under the bench root: never run sandboxed.
const { stageDicowApp } = await import(process.argv[2]);
console.log(stageDicowApp({ stage: process.argv[3], cache: process.argv[4] }));
