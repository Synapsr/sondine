"""lists.py OUT.json : the lists of dicow-vocabulary-prompt-2026-12-24.md, for every request of the earlier study.
One fixed list per language: public products and the split's names, alternating, shuffled with seed vocabulary-prompt/1,
any word a reference of the corpus holds taken out. VoxPopuli: the cut's spoken names, then the fixed list, up to the size,
shuffled by the request's id. Meetings and traces: the fixed list without the words of the request's reference.
`trap100` is the earlier study's list of 100 (traps included); `rev50` the list of 50 reversed.
Words go as core gives them: all lower case gets a capital first letter; a word with a capital stays."""
import json, random, re, sys, hashlib
from pathlib import Path
import os
ROOT = os.environ["DICOW_BENCH_ROOT"]
N = Path(f"{ROOT}/dicow-names")
PRODUCTS = """Kubernetes Figma Grafana PostgreSQL Tailscale Raycast Supabase Vercel Netlify Terraform Ansible Redis MongoDB
Elasticsearch Kibana Docker GitLab GitHub Bitbucket Jira Trello Asana Miro Airtable Zapier Shopify WooCommerce Magento Webflow
Canva Todoist Evernote Dropbox OneDrive iCloud WhatsApp Skype Spotify Deezer Netflix Qonto Doctolib BlaBlaCar Leboncoin Vinted
Deliveroo Airbnb Waze Mapbox Algolia Datadog PagerDuty Mailchimp HubSpot Salesforce Pipedrive Zendesk Freshdesk Calendly
Typeform Ollama LangChain PyTorch TensorFlow Kotlin SwiftUI Xcode Nuxt Svelte Deno Tauri Haskell Erlang Clojure Grafana""".split()
def toks(t):
    t = t.lower().replace("’", "'").replace("_", " ").replace("-", " ")
    t = re.sub(r"\b(jusqu|lorsqu|puisqu|qu|[ldjnmstc])'", r"\1' ", t)
    return re.findall(r"[^\s.,;:!?«»\"()*…]+", t)
def written(w): return w[0].upper() + w[1:] if w == w.lower() else w
def shuffled(xs, seed):
    xs = list(xs); random.Random(hashlib.sha256(seed.encode()).digest()).shuffle(xs); return xs
reqs = json.load(open(N / "data/requests.json"))
lang_of = {"vox": "fr", "summre": "fr", "trace": "fr", "voxen": "en"}
heard = {"fr": set(), "en": set()}
for r in reqs: heard[lang_of[r["corpus"]]] |= set(toks(r["ref"]))
products = list(dict.fromkeys(PRODUCTS))
# What a user would list: a person's, a place's or an organisation's name; not a people, a language or a title.
meetings = set(w for r in reqs if r["corpus"] in ("summre", "trace") for w in toks(r["ref"]))
SUFFIXES = ("iens", "iennes", "ains", "aines", "ais", "aises", "ois", "oises", "ese", "ish", "ians", "ans", "ens", "ites", "iques", "ques", "aux", "'s")
common = set(l.strip() for l in open("/usr/share/dict/words") if l.strip() == l.strip().lower())
def proper(w): return w.lower() not in common and len(w) >= 4 and "'" not in w and not w.lower().endswith(SUFFIXES) and w.lower() not in meetings and not w.lower().startswith(("commission", "parlement", "conseil", "fédér", "confédér"))
fixed = {}
for lang in ("fr", "en"):
    names = json.load(open(N / f"data/{lang}/manifest.json"))["names"]
    p = shuffled([w for w in products if w.lower() not in heard[lang]], "vocabulary-prompt/1 products " + lang)
    n = shuffled([w for w in names if proper(w)], "vocabulary-prompt/1 names " + lang)
    seq = [x for pair in zip(p, n) for x in pair]
    fixed[lang] = [written(w) for w in seq[:100]]
out = {"fixed": fixed, "requests": {}}
for r in reqs:
    lang = lang_of[r["corpus"]]; ref = set(toks(r["ref"]))
    lists = {}; roles = {}
    spoken = [written(w) for w in r.get("spoken", [])] if r["corpus"] in ("vox", "voxen") else []
    for w in spoken: roles[w.lower()] = "spoken"
    rest = [w for w in fixed[lang] if w.lower() not in ref and w.lower() not in roles]
    for w in rest: roles.setdefault(w.lower(), "product" if w in products else "other")
    for size in (20, 50, 100):
        words = spoken[:size] + rest[: max(0, size - len(spoken))]
        lists[str(size)] = shuffled(words, "vocabulary-prompt/1 " + r["id"]) if spoken else words
    lists["rev50"] = lists["50"][::-1]
    lists["trap100"] = [written(w) for w in r["lists"]["100"]]
    out["requests"][r["id"]] = {"lists": lists, "roles": roles, "trap_roles": {w.lower(): r["roles"][w] for w in r["lists"]["100"]}}
json.dump(out, open(sys.argv[1], "w"), ensure_ascii=False)
print({k: len(v) for k, v in fixed.items()}, fixed["fr"][:12], fixed["en"][:8])
