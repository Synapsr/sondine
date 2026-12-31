export const captureStartUsage = `capture-start run --dir <folder> [options]
      How long the helper takes, from its spawn, to answer core and to drain its first
      microphone block, on generated spools that keep the manifests of many erased runs
      (ADR 004, « Recovery at start »). Each spool lives in an APFS disk image in <folder>,
      detached and attached again before each cold start (a cold cache without sudo). The
      real sondine-audio, fake hardware; nobody's audio. Waits for the 1-min load to fall
      under --max-load before each start.
        --runs <0,5000,20000>   old runs (manifests only) of each spool
        --repeat <3>            cold and warm starts per spool
        --helper <path>         default native/.build/release/sondine-audio
        --max-load <20>
        --label <id>            name of the result (default "local")
        --out <dir>             default bench/results/local`;
