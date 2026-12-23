"""Where French words written apart take back their hyphen (ADR 066, ADR 067).

DiCoW writes « peut être », « est ce que », « vingt cinq » for « peut-être »,
« est-ce que », « vingt-cinq ». `joins` says, for each pair of neighbouring
words of one segment, whether they make one hyphenated word, by a closed rule
and closed lists measured on public texts (bench/results/hyphens-2026-12-23.md):
a hyphen missing is better than one wrong, so only where the context settles
it. The Mac's sondine-readable (native/Sources/SondineReadable/french-hyphens.swift)
has the same rule and lists, and both answer
packages/engines/src/readable/fixtures/hyphens.json.
"""
from __future__ import annotations

from typing import Optional


def _words(text: str) -> frozenset[str]:
    return frozenset(text.split())


# Every list, by the name the fixture gives it.
LISTS: dict[str, frozenset[str]] = {
    # After one of these the verb that follows has its subject: no inversion.
    "subjects": _words(
        """je j' tu il elle on nous vous ils elles ça ce c' cela qui ne n' me m' te t' se s' le la les lui leur
        y en qu'il qu'elle qu'on qu'ils qu'elles l'on j'en j'y m'en t'en s'en n'en"""
    ),
    "units": _words("deux trois quatre cinq six sept huit neuf"),
    "unitOrdinals": _words("deuxième troisième quatrième cinquième sixième septième huitième neuvième"),
    "tens": _words("vingt trente quarante cinquante soixante"),
    "teens": _words("dix onze douze treize quatorze quinze seize"),
    "teenOrdinals": _words("dixième onzième douzième treizième quatorzième quinzième seizième"),
    # Finite verbs and words after which « peut être » is the adverb.
    "peutEtreHosts": _words(
        """suis es est sommes êtes sont étais était étions étiez étaient serai seras sera serons serez seront
        serais serait serions seriez seraient c'est c'était n'est n'était ai as a avons avez ont avais avait
        avions aviez avaient aurai auras aura aurons aurez auront aurais aurait aurions auriez auraient n'a
        n'ont n'ai vais vas va allons allez vont allait allaient irait faut faudra faudrait fallait peux peut
        pouvons pouvez peuvent pourra pourrait pourrons pourrions pourrez pourriez pourront pourraient dois
        doit devons devez doivent devra devrait devrions devriez veux veut voulons voulez veulent voudrais
        voudrait fais fait faisons faites font fera ferait permettra permettrait permettront
        mais ou donc alors oui non euh ben bah bon aussi pas là voire"""
    ),
    # A finite verb after « peut être »: it is not a verb then.
    "peutEtreNext": _words(
        """suis est sont était serait sera ai a avons avez ont avait aurait aurais aurions auriez va vont
        faut faudrait faudra pourrait pourrions pourriez pourraient pouvons pouvez devrait devrions devriez
        devons devez n'est n'ai n'a n'était c'est parce"""
    ),
    # Before « peut être que », a subject makes it a verb (« ne peut être que »).
    "peutEtreQueStop": _words("ne n' qui que qu'il qu'elle qu'on l'on"),
    # « il faut il faut », « sont ils ont »: a word said again, no inversion.
    "finite": _words(
        """suis es est sommes êtes sont était étaient serait sera ai as a avons avez ont avait aurait va vont
        faut faudrait peut peuvent pourrait doit veut sait fait"""
    ),
    "estCeBefore": _words(
        "être mais ou alors donc quoi pourquoi comment quand combien euh ben bah bon oui non enfin puis aussi là"
    ),
    # Verb forms, each with the pronouns it agrees with when they follow it.
    "inversionsJe": _words("suis dois"),
    "inversionsTu": _words("as es peux veux dois sais vois crois vas penses connais trouves"),
    "inversionsIl": _words("est était sera serait peut pourrait veut voudrait doit devrait faut faudrait sait vaut"),
    "inversionsNous": _words("avons sommes pouvons devons voulons savons pourrions devrions"),
    "inversionsVous": _words(
        """avez êtes pouvez voulez savez voyez croyez devez pourriez voudriez auriez seriez connaissez pensez
        trouvez"""
    ),
    "inversionsIls": _words(
        "sont étaient seront seraient ont peuvent pourraient veulent doivent devraient savent vont"
    ),
    # « qui plus est il », « tant s'en faut il »: the verb ends a phrase.
    "inversionBeforeStop": _words("plus faut"),
    "inversionAfterStop": _words("même mêmes aussi seul seule seuls seules y"),
    "imperatives": _words(
        """dis-moi dites-moi excuse-moi excusez-moi écoute-moi écoutez-moi regarde-moi regardez-moi
        laisse-moi laissez-moi donne-moi donnez-moi montre-moi montrez-moi attends-moi explique-moi
        expliquez-moi rappelle-moi aide-moi allez-y vas-y allons-y"""
    ),
    "ceThat": _words("celui celle ceux celles"),
    "laAfter": _words("bas haut dessus dessous dedans"),
    "ciAfter": _words("dessus dessous joint jointe joints jointes après contre inclus incluse"),
    "demonstratives": _words("ce cet cette ces"),
    # Not a noun between « ce » and « là ».
    "ceNStop": _words(
        """est sont sera seront serait seraient fut était étaient soit n'est n'était ne n' que qu' qui dont
        à de en y se s' l' la le les un une des du au aux pas plus bien vraiment donc alors aussi encore déjà
        toujours jamais peut doit"""
    ),
    "ceNAfterStop": _words("où encore aussi même"),
    # « mets ce bouton là »: after a verb that places, « là » is the place.
    "placing": _words(
        """mets met mettez mettons mettent mettre mis mise pose poses posez posons posent poser posé posée
        place places placez plaçons placent placer placé placée colle colles collez collons collent coller
        collé collée range ranges rangez rangeons rangent ranger rangé rangée glisse glisses glissez glissons
        glissent glisser glissé glissée dépose déposes déposez déposons déposent déposer déposé déposée
        ajoute ajoutes ajoutez ajoutons ajoutent ajouter ajouté ajoutée déplace déplaces déplacez déplaçons
        déplacent déplacer déplacé déplacée laisse laisses laissez laissons laissent laisser laissé laissée
        écris écrit écrivez écrire"""
    ),
    "memePronouns": _words("moi toi lui elle nous vous eux elles soi"),
    "memeAfterStop": _words("si s'il s'ils pas plus quand lorsque que"),
    # Words written with a hyphen, two or three of them; a capital is the written form's.
    "fixed": _words(
        """rendez-vous week-end week-ends États-Unis après-midi au-delà au-dessus au-dessous par-dessus
        grand-mère grand-père grands-parents grand-chose soi-disant quelques-uns quelques-unes porte-parole
        vice-président vice-présidente procès-verbal jusque-là vis-à-vis arc-en-ciel rez-de-chaussée"""
    ),
}

_INVERSION_PRONOUNS = {
    "inversionsJe": "je",
    "inversionsTu": "tu",
    "inversionsIl": "il elle on",
    "inversionsNous": "nous",
    "inversionsVous": "vous",
    "inversionsIls": "ils elles",
}
INVERSION = frozenset(
    (verb, pronoun)
    for name, pronouns in _INVERSION_PRONOUNS.items()
    for pronoun in pronouns.split()
    for verb in LISTS[name]
)
FIXED = {tuple(word.lower().split("-")): word.split("-") for word in LISTS["fixed"]}
_INFINITIVE_ENDS = ("er", "ir", "re", "oir")


def _elided(word: str) -> str:
    """« l'après » as « après »: a fixed word after an elided article."""
    return word[2:] if word.startswith("l'") else word


def joins(words: list[str]) -> list[Optional[str]]:
    """For each boundary between `words[i]` and `words[i + 1]`, the family that
    joins them, or None. The words are one segment's, in small letters and
    without marks."""
    L = LISTS
    words = [word.replace("’", "'") for word in words]
    n = len(words)
    out: list[Optional[str]] = [None] * max(0, n - 1)

    def at(i: int) -> str:
        return words[i] if 0 <= i < n else ""

    for i in range(n - 1):
        prev, a, b, nxt = at(i - 1), words[i], words[i + 1], at(i + 2)
        nxt_que = nxt in ("que", "qui") or nxt.startswith("qu'")
        family = None
        if b == "ce" and a == "qu'est" and nxt_que:
            family = "est-ce"
        elif b == "ce" and a == "n'est" and nxt == "pas":
            family = "est-ce"
        elif b == "ce" and a == "est" and nxt != "qui" and (prev == "" or prev in L["estCeBefore"]):
            family = "est-ce"
        elif a == "peut" and b == "être" and (
            prev in L["peutEtreHosts"]
            or (
                prev not in L["subjects"]
                and prev not in L["peutEtreQueStop"]
                and (nxt_que or nxt in L["peutEtreNext"] or (nxt == "y" and at(i + 3) == "a"))
            )
        ):
            family = "peut-être"
        elif a == "c'est" and b == "à" and nxt == "dire":
            family = "c'est-à-dire"
        elif prev == "c'est" and a == "à" and b == "dire":
            family = "c'est-à-dire"
        elif b == "t" and nxt in ("il", "elle", "on") and a[-1:] in ("a", "e"):
            family = "inversion"
        elif a == "t" and b in ("il", "elle", "on") and prev[-1:] in ("a", "e"):
            family = "inversion"
        elif (
            (a, b) in INVERSION
            and prev not in L["subjects"]
            and prev not in L["inversionBeforeStop"]
            and nxt not in L["inversionAfterStop"]
            and nxt not in L["finite"]
        ):
            family = "inversion"
        elif (
            f"{a}-{b}" in L["imperatives"]
            and prev not in L["subjects"]
            # « allez y habiter »: y belongs to the verb after.
            and not (b == "y" and nxt.endswith(_INFINITIVE_ENDS))
        ):
            family = "inversion"
        elif a in L["ceThat"] and b in ("là", "ci") and nxt not in L["laAfter"]:
            family = "là-ci"
        elif a == "là" and b in L["laAfter"] and (i == 0 or out[i - 1] is None):
            family = "là-ci"
        elif a == "ci" and b in L["ciAfter"] and (i == 0 or out[i - 1] is None):
            family = "là-ci"
        elif (
            b in ("là", "ci")
            and prev in L["demonstratives"]
            and a not in L["ceNStop"]
            and nxt not in L["laAfter"]
            and nxt not in L["ceNAfterStop"]
            and at(i - 2) not in L["placing"]
        ):
            family = "là-ci"
        elif a in L["memePronouns"] and b in ("même", "mêmes") and nxt not in L["memeAfterStop"]:
            family = "même"
        elif a == "dix" and b in ("sept", "huit", "neuf", "septième", "huitième", "neuvième"):
            family = "number"
        elif a in L["tens"] and (b in L["units"] or b in L["unitOrdinals"]):
            family = "number"
        elif a == "soixante" and (b in L["teens"] or b in L["teenOrdinals"]):
            family = "number"
        elif a == "quatre" and b in ("vingt", "vingts", "vingtième"):
            family = "number"
        elif (
            a == "vingt"
            and prev == "quatre"
            and (b in L["units"] or b in L["teens"] or b in L["unitOrdinals"] or b in L["teenOrdinals"] or b in ("un", "unième"))
        ):
            family = "number"
        elif (a, b) in FIXED or (_elided(a), b) in FIXED or (a, b, nxt) in FIXED or (prev, a, b) in FIXED:
            family = "fixed"
        out[i] = family
    return out


def capitals(words: list[str], i: int) -> tuple[bool, bool]:
    """Whether a fixed word joined at `i` writes its two words there with a capital (« États-Unis »)."""
    for start in (i - 1, i):
        for size in (3, 2):
            key = [_elided(word) if k == start else word for k, word in enumerate(words)][max(0, start) : start + size]
            parts = FIXED.get(tuple(key)) if start >= 0 else None
            if parts is not None and len(parts) == size and start <= i < start + size - 1:
                first, second = parts[i - start], parts[i - start + 1]
                return first[:1].isupper(), second[:1].isupper()
    return False, False
