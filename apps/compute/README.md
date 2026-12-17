# sondine-compute

Transcribes for Macs that cannot run Sondine's model (ADR 040): the same
weights as on a Mac, behind an HTTP server whose every message is sealed for
its own key (`packages/engines/src/remote`). On disk it keeps its key and, per
Mac, a hash of its token, the name you gave it, when it was added, when it was
last used and the seconds transcribed that month; never audio or text
([docs/network.md](../../docs/network.md)).

Whoever administers the machine, or any program with its rights (an agent
with Docker or `sudo` included), can read what it works on.

## Install (Linux x86-64, NVIDIA card with 8 GB or more, 32 GB of RAM)

Node 24, the NVIDIA driver and `libvulkan1`. Then, in an empty folder:

```bash
# speech.cpp 0.9.3, the release Sondine uses, checked
curl -fsSLO https://github.com/nyosegawa/speech.cpp/releases/download/v0.9.3/speech-0.9.3-linux-x64-vulkan.zip
curl -fsSL https://github.com/nyosegawa/speech.cpp/releases/download/v0.9.3/SHA256SUMS | grep linux-x64-vulkan | sha256sum -c -
unzip speech-0.9.3-linux-x64-vulkan.zip

# the model, 19 GB; the server checks its SHA-256 at each start
mkdir -p model && curl -fL -o model/model.gguf \
  https://huggingface.co/sakasegawa/NVIDIA-Nemotron-3.5-Transcribe-30B-A4B-GGUF/resolve/55d289085ed6b1acd1cfd2e6cf279fdeb32fee5f/NVIDIA-Nemotron-3.5-Transcribe-30B-A4B-IQ4_NL.gguf

# the server, from this repository: pnpm --filter @sondine/compute build
cp <repository>/apps/compute/dist/sondine-compute.js .
```

Run it, on an address your Macs reach (Tailscale's here):

```bash
SONDINE_COMPUTE_LISTEN=100.x.y.z:8443 node sondine-compute.js serve
```

`node sondine-compute.js` lists the settings. The card needs 3.7 GB free, and
each of the 23 layers of experts it keeps takes 0.72 GB more; the others run on
the CPU. The model leaves the card after three minutes without work;
`SONDINE_COMPUTE_IDLE_UNLOAD_SEC` sets how long, and `0` keeps it loaded.

## Add a Mac

```bash
node sondine-compute.js add "Marie's Mac" --endpoint http://100.x.y.z:8443
```

Paste the line it prints in Sondine: Réglages ▸ Transcription ▸ Votre machine.
It holds that Mac's token: send it as you would a password. `list` shows the
Macs, `remove` takes one's access away at once.

## As a service

`~/.config/systemd/user/sondine-compute.service`, then
`systemctl --user enable --now sondine-compute` (and
`loginctl enable-linger`, so it runs without a session):

```ini
[Service]
WorkingDirectory=%h/sondine-compute
Environment=SONDINE_COMPUTE_LISTEN=100.x.y.z:8443
ExecStart=/usr/bin/node sondine-compute.js serve
Restart=on-failure
RestartSec=10
UMask=0077
LimitCORE=1
MemorySwapMax=0
NoNewPrivileges=yes

[Install]
WantedBy=default.target
```

`LimitCORE=1` keeps a crash from being dumped, audio included: at 0, Ubuntu's
apport still writes the dump to `/var/crash`. `MemorySwapMax=0` keeps the service's memory, and the model's process, out of
swap, where it would outlive the request. Without that line, turn the
machine's swap off, or encrypt it with a key made at each start.

On a machine that runs other work too, bound the service in the same file. Its
worker keeps in RAM the layers of experts the card does not hold, 0.72 GB each:
about 6 GB beside a free 16 GB card, but 14.5 GB when other work leaves it only
5 GB of the card, and more during a long request. The kernel caches pages of
the model file on top:

```ini
[Service]
MemoryHigh=22G
MemoryMax=24G
```

Past `MemoryHigh` the kernel takes the service's own cache back first. Past
`MemoryMax` it stops the worker: the request it was on fails, and the next one
starts it again. `SONDINE_COMPUTE_IDLE_UNLOAD_SEC=60` gives the memory back
sooner after the last request, and the next one loads the model again.

## In Docker

On Linux with the NVIDIA driver and the NVIDIA Container Toolkit, in an empty folder:

```bash
cp <repository>/apps/compute/Dockerfile <repository>/apps/compute/compose.yaml .
cp <repository>/apps/compute/dist/sondine-compute.js .
mkdir -p model state # the model in model/model.gguf, fetched as above
cat > .env <<EOF
SONDINE_COMPUTE_LISTEN=100.x.y.z:8443
SONDINE_UID=$(id -u)
SONDINE_GID=$(id -g)
EOF
docker compose up -d --build
docker compose run --rm compute add "Marie's Mac" --endpoint http://100.x.y.z:8443
```

The image fetches speech.cpp 0.9.3 and checks it. The model is mounted read-only, and
`state/` holds what the server keeps; its other settings go in `.env` too. The container
listens on the machine's network, out of swap and without crash dumps. It may use 24 GB
of RAM (`mem_limit`): the worker holds up to about 14.5 GB once loaded when other work
shares the card (see above), more during a long request, and below that the kernel kills
it in the middle of one. speech.cpp reaches
the card through Vulkan: `NVIDIA_DRIVER_CAPABILITIES=all` and the image's EGL and X11
libraries let the driver start; without them it finds only the CPU.

## Lightweight engine: DiCoW + Nemotron-3-Diarization (~4 GB VRAM, 99 languages)

For smaller GPUs (6–8 GB VRAM and up) or higher throughput without CPU MoE offloading,
`sondine-compute` can run `SONDINE_COMPUTE_ENGINE=dicow` ([ADR 066](../../docs/decisions/066-dicow-compute-engine.md)):
`speech.cpp`'s pinned `Nemotron-3-Diarization 99M Q8_0` (106 MB, 8 speakers) guides
`BUT-FIT/DiCoW_v3_3_large` (1.6 B Whisper-large-v3 with diagonal FDDT adapters, 99 languages)
inside `dicow-worker/worker.py`.

```bash
cp <repository>/apps/compute/Dockerfile.dicow <repository>/apps/compute/compose.dicow.yaml .
cp -r <repository>/apps/compute/dicow-worker .
cp <repository>/apps/compute/dist/sondine-compute.js .
mkdir -p model state
# Diarizer (106 MB, SHA-256 checked at startup)
curl -fL -o model/diarizer.gguf \
  https://huggingface.co/sakasegawa/Nemotron-3-Diarization-GGUF/resolve/9096d41cb78bba7ac882b96d453e25239eac692b/Nemotron-3-Diarization-99M-Q8_0.gguf
# Pre-download pinned DiCoW v3.3 Large snapshot (3.1 GB, CC-BY-4.0)
huggingface-cli download BUT-FIT/DiCoW_v3_3_large \
  --revision e4198692189ff6058eaa1e7b63401911e0d78974 --local-dir model/dicow
docker compose -f compose.dicow.yaml up -d --build
```

Existing Sondine Macs work as-is over the same Noise v1 protocol; no change to
pairing links. Sondine from 0.28 asks the server which engine it runs and
records DiCoW as the transcripts' engine; older Macs record Nemotron.

The image installs the worker's Python packages at the versions of
`dicow-worker/constraints.txt`. When the worker refuses a request, the server's
`failed` line carries a `reason` of a closed list (`cuda-oom`, `cuda-error`,
`diarize-exit`, `diarize-output`, `inference-failed`…), never the worker's
words; `cuda-oom` makes the Mac send the request again later.

### Both engines, the Macs choose

`SONDINE_COMPUTE_ENGINE=dicow,nemotron` runs both in the DiCoW image, the first
the default, with `SONDINE_COMPUTE_MODEL` pointing at Nemotron's file and
Nemotron's memory limit (24g: one engine is loaded at a time, the larger
sets it). Sondine from 0.28 shows « Efficient (recommandé) » and
« Conversations multilingues » under the Cloud's card; older Macs, and Macs
that do not choose, get the default. A request for the other engine waits for the one loaded to leave
the card first, about 10 s towards DiCoW and 25 to 35 s towards Nemotron; the
server logs each change as `engine-switched`, with its duration.

## The beta and invited waves

> **Upgrading from 0.9.0:** back up `state/` before updating `sondine-compute`.
> Older 0.9.0 servers use strict schemas that reject the new plan/usage fields,
> so rolling back without a copy of `state/` will not work.

`SONDINE_COMPUTE_BETA_PLACES=10` lets anyone take a place in one click, until
all are taken; when all are, a place unused for two weeks goes to the next person.
`SONDINE_COMPUTE_BETA_HOURS` bounds each open-beta place's month (UTC calendar
month). Behind Cloudflare Tunnel, `SONDINE_COMPUTE_ADDRESS_HEADER=cf-connecting-ip`
lets the server slow down claims by address. The app knows the beta by `CLOUD_BETA`
(`apps/desktop/src/shared/cloud.ts`): the tunnel's URL and the key
`sondine-compute key` prints.

For invite-only waves, leave `SONDINE_COMPUTE_BETA_PLACES=0` and issue tokens
per plan using an **opaque label** (never a person's real name or e-mail):

```bash
# 60-minute cumulative free trial (does not reset monthly; override with --hours or --minutes)
node sondine-compute.js add "wave1-001" --endpoint https://cloud.sondine.app --plan trial

# upgrade the same link in place to the monthly Cloud plan (40 h/month, UTC calendar month)
node sondine-compute.js set-plan <id> cloud

# add a 10-hour top-up pack (spent only past the monthly limit, persists across months; also accepts --minutes)
node sondine-compute.js topup <id> --hours 10
```

Invited clients (`trial`, `cloud`) stay active while open claims are closed,
are never evicted by idle beta recycling, and cannot be removed by a client's
`leave` request (only `sondine-compute remove` deletes them). Downgrading a
`cloud` or `own` client to `trial`, or adding top-ups to `trial`/`own`, is refused.

## The Cloud's wave and payment

The Cloud sells its hours from the app ([ADR 047](../../docs/decisions/047-cloud-billing.md)).
`node sondine-compute.js places 10` opens a wave of ten places, without a
restart: anyone takes a place and its 60-minute trial in one click, the app
shows the share of places taken, and the old beta `claim` is refused while a
wave is open. The beta's places already taken keep working as long as
`SONDINE_COMPUTE_BETA_PLACES` stays above 0: set to 0, it closes them too. `places` alone
shows how many are taken; `places 0` closes the wave. A place unused for 14 days
stops counting, without being erased.

With these three settings, a place pays from the app; with none, the server
takes no payment:

```bash
SONDINE_COMPUTE_STRIPE_KEY=rk_…               # restricted: Checkout Sessions write, Customer portal write,
                                              # Subscriptions read, Prices read
SONDINE_COMPUTE_STRIPE_WEBHOOK_SECRET=whsec_… # the endpoint PUBLIC_URL/v1/stripe
SONDINE_COMPUTE_PUBLIC_URL=https://cloud.sondine.app
SONDINE_COMPUTE_STRIPE_PORTAL=bpc_…           # optional: the portal's settings
```

`scripts/stripe-setup.ts` makes the product, its prices, the portal's settings
and, with `--webhook`, the endpoint (its secret goes to `--secret-file`, never to
the screen); it refuses a live key without `--live`. In Stripe's dashboard, set
the terms' URL in the public details (Checkout's consent needs it) and the tax
registrations. The server writes, beside the places, `billing/` (a random
reference Stripe knows the place by, its customer and subscription),
`stripe-events.json` and `wave.json`. `rekey ID --endpoint URL` gives a lost
Mac's place a new link; the old one stops working. Stop the server first: rekey
moves the place's files, and refuses while the server says it runs.

On Synapsr's server the service runs in Docker Compose (project `sondine`,
service `compute`): copy `state/` aside, replace the bundle, set the variables
in `compose.yaml`, then `docker compose up -d --force-recreate compute`.
