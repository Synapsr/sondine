import Foundation

/// Where French words written apart take back their hyphen (ADR 067): DiCoW writes « peut être »,
/// « est ce que », « vingt cinq » for « peut-être », « est-ce que », « vingt-cinq ». A closed rule
/// over closed lists, measured on public texts (`bench/results/hyphens-2026-12-23.md`): a hyphen
/// missing is better than one wrong, so only where the context settles it. The server's
/// `apps/compute/dicow-worker/hyphens.py` has the same rule and lists, and both answer
/// `packages/engines/src/readable/fixtures/hyphens.json`.
public enum FrenchHyphens {
    private static func words(_ text: String) -> Set<String> {
        Set(text.split(whereSeparator: \.isWhitespace).map(String.init))
    }

    /// Every list, by the name the fixture gives it.
    public static let lists: [String: Set<String>] = [
        // After one of these the verb that follows has its subject: no inversion.
        "subjects": words("""
            je j' tu il elle on nous vous ils elles ça ce c' cela qui ne n' me m' te t' se s' le la les lui leur
            y en qu'il qu'elle qu'on qu'ils qu'elles l'on j'en j'y m'en t'en s'en n'en
            """),
        "units": words("deux trois quatre cinq six sept huit neuf"),
        "unitOrdinals": words("deuxième troisième quatrième cinquième sixième septième huitième neuvième"),
        "tens": words("vingt trente quarante cinquante soixante"),
        "teens": words("dix onze douze treize quatorze quinze seize"),
        "teenOrdinals": words("dixième onzième douzième treizième quatorzième quinzième seizième"),
        // Finite verbs and words after which « peut être » is the adverb.
        "peutEtreHosts": words("""
            suis es est sommes êtes sont étais était étions étiez étaient serai seras sera serons serez seront
            serais serait serions seriez seraient c'est c'était n'est n'était ai as a avons avez ont avais avait
            avions aviez avaient aurai auras aura aurons aurez auront aurais aurait aurions auriez auraient n'a
            n'ont n'ai vais vas va allons allez vont allait allaient irait faut faudra faudrait fallait peux peut
            pouvons pouvez peuvent pourra pourrait pourrons pourrions pourrez pourriez pourront pourraient dois
            doit devons devez doivent devra devrait devrions devriez veux veut voulons voulez veulent voudrais
            voudrait fais fait faisons faites font fera ferait permettra permettrait permettront
            mais ou donc alors oui non euh ben bah bon aussi pas là voire
            """),
        // A finite verb after « peut être »: it is not a verb then.
        "peutEtreNext": words("""
            suis est sont était serait sera ai a avons avez ont avait aurait aurais aurions auriez va vont
            faut faudrait faudra pourrait pourrions pourriez pourraient pouvons pouvez devrait devrions devriez
            devons devez n'est n'ai n'a n'était c'est parce
            """),
        // Before « peut être que », a subject makes it a verb (« ne peut être que »).
        "peutEtreQueStop": words("ne n' qui que qu'il qu'elle qu'on l'on"),
        // « il faut il faut », « sont ils ont »: a word said again, no inversion.
        "finite": words("""
            suis es est sommes êtes sont était étaient serait sera ai as a avons avez ont avait aurait va vont
            faut faudrait peut peuvent pourrait doit veut sait fait
            """),
        "estCeBefore": words(
            "être mais ou alors donc quoi pourquoi comment quand combien euh ben bah bon oui non enfin puis aussi là"
        ),
        // Verb forms, each with the pronouns it agrees with when they follow it.
        "inversionsJe": words("suis dois"),
        "inversionsTu": words("as es peux veux dois sais vois crois vas penses connais trouves"),
        "inversionsIl": words("est était sera serait peut pourrait veut voudrait doit devrait faut faudrait sait vaut"),
        "inversionsNous": words("avons sommes pouvons devons voulons savons pourrions devrions"),
        "inversionsVous": words("""
            avez êtes pouvez voulez savez voyez croyez devez pourriez voudriez auriez seriez connaissez pensez
            trouvez
            """),
        "inversionsIls": words("sont étaient seront seraient ont peuvent pourraient veulent doivent devraient savent vont"),
        // « qui plus est il », « tant s'en faut il »: the verb ends a phrase.
        "inversionBeforeStop": words("plus faut"),
        "inversionAfterStop": words("même mêmes aussi seul seule seuls seules y"),
        "imperatives": words("""
            dis-moi dites-moi excuse-moi excusez-moi écoute-moi écoutez-moi regarde-moi regardez-moi
            laisse-moi laissez-moi donne-moi donnez-moi montre-moi montrez-moi attends-moi explique-moi
            expliquez-moi rappelle-moi aide-moi allez-y vas-y allons-y
            """),
        "ceThat": words("celui celle ceux celles"),
        "laAfter": words("bas haut dessus dessous dedans"),
        "ciAfter": words("dessus dessous joint jointe joints jointes après contre inclus incluse"),
        "demonstratives": words("ce cet cette ces"),
        // Not a noun between « ce » and « là ».
        "ceNStop": words("""
            est sont sera seront serait seraient fut était étaient soit n'est n'était ne n' que qu' qui dont
            à de en y se s' l' la le les un une des du au aux pas plus bien vraiment donc alors aussi encore déjà
            toujours jamais peut doit
            """),
        "ceNAfterStop": words("où encore aussi même"),
        // « mets ce bouton là »: after a verb that places, « là » is the place.
        "placing": words("""
            mets met mettez mettons mettent mettre mis mise pose poses posez posons posent poser posé posée
            place places placez plaçons placent placer placé placée colle colles collez collons collent coller
            collé collée range ranges rangez rangeons rangent ranger rangé rangée glisse glisses glissez glissons
            glissent glisser glissé glissée dépose déposes déposez déposons déposent déposer déposé déposée
            ajoute ajoutes ajoutez ajoutons ajoutent ajouter ajouté ajoutée déplace déplaces déplacez déplaçons
            déplacent déplacer déplacé déplacée laisse laisses laissez laissons laissent laisser laissé laissée
            écris écrit écrivez écrire
            """),
        "memePronouns": words("moi toi lui elle nous vous eux elles soi"),
        "memeAfterStop": words("si s'il s'ils pas plus quand lorsque que"),
        // Words written with a hyphen, two or three of them; a capital is the written form's.
        "fixed": words("""
            rendez-vous week-end week-ends États-Unis après-midi au-delà au-dessus au-dessous par-dessus
            grand-mère grand-père grands-parents grand-chose soi-disant quelques-uns quelques-unes porte-parole
            vice-président vice-présidente procès-verbal jusque-là vis-à-vis arc-en-ciel rez-de-chaussée
            """),
    ]

    private static func list(_ name: String) -> Set<String> { lists[name]! }
    private static let subjects = list("subjects"), units = list("units"), unitOrdinals = list("unitOrdinals")
    private static let tens = list("tens"), teens = list("teens"), teenOrdinals = list("teenOrdinals")
    private static let peutEtreHosts = list("peutEtreHosts"), peutEtreNext = list("peutEtreNext")
    private static let peutEtreQueStop = list("peutEtreQueStop"), finite = list("finite")
    private static let estCeBefore = list("estCeBefore"), imperatives = list("imperatives")
    private static let inversionBeforeStop = list("inversionBeforeStop"), inversionAfterStop = list("inversionAfterStop")
    private static let ceThat = list("ceThat"), laAfter = list("laAfter"), ciAfter = list("ciAfter")
    private static let demonstratives = list("demonstratives"), ceNStop = list("ceNStop")
    private static let ceNAfterStop = list("ceNAfterStop"), placing = list("placing")
    private static let memePronouns = list("memePronouns"), memeAfterStop = list("memeAfterStop")

    private static let inversionPronouns: [String: String] = [
        "inversionsJe": "je", "inversionsTu": "tu", "inversionsIl": "il elle on",
        "inversionsNous": "nous", "inversionsVous": "vous", "inversionsIls": "ils elles",
    ]
    /// « verb pronoun » pairs that agree.
    private static let inversion: Set<String> = Set(inversionPronouns.flatMap { name, pronouns in
        pronouns.split(separator: " ").flatMap { pronoun in list(name).map { "\($0) \(pronoun)" } }
    })
    /// The fixed words by their small letters' parts joined with a space, each with its written parts.
    private static let fixed: [String: [String]] = Dictionary(uniqueKeysWithValues: list("fixed").map { word in
        let parts = word.split(separator: "-").map(String.init)
        return (parts.map { $0.lowercased() }.joined(separator: " "), parts)
    })

    /// « l'après » as « après »: a fixed word after an elided article.
    private static func elided(_ word: String) -> String {
        word.hasPrefix("l'") ? String(word.dropFirst(2)) : word
    }

    /// For each boundary between `words[i]` and `words[i + 1]`, the family that joins them, or nil.
    /// The words are one segment's, in small letters and without marks.
    public static func joins(_ given: [String]) -> [String?] {
        let words = given.map { $0.replacingOccurrences(of: "’", with: "'") }
        let n = words.count
        var out = [String?](repeating: nil, count: max(0, n - 1))
        func at(_ i: Int) -> String { i >= 0 && i < n ? words[i] : "" }
        func fixedHas(_ parts: String...) -> Bool { fixed[parts.joined(separator: " ")] != nil }
        guard n > 1 else { return out }
        for i in 0..<(n - 1) {
            let (prev, a, b, next) = (at(i - 1), words[i], words[i + 1], at(i + 2))
            let nextQue = next == "que" || next == "qui" || next.hasPrefix("qu'")
            let lastOfPrev = prev.last.map(String.init) ?? ""
            let lastOfA = a.last.map(String.init) ?? ""
            let free = i == 0 || out[i - 1] == nil
            var family: String?
            if b == "ce" && a == "qu'est" && nextQue {
                family = "est-ce"
            } else if b == "ce" && a == "n'est" && next == "pas" {
                family = "est-ce"
            } else if b == "ce" && a == "est" && next != "qui" && (prev.isEmpty || estCeBefore.contains(prev)) {
                family = "est-ce"
            } else if a == "peut" && b == "être" && (
                peutEtreHosts.contains(prev)
                    || (!subjects.contains(prev) && !peutEtreQueStop.contains(prev)
                        && (nextQue || peutEtreNext.contains(next) || (next == "y" && at(i + 3) == "a")))
            ) {
                family = "peut-être"
            } else if a == "c'est" && b == "à" && next == "dire" {
                family = "c'est-à-dire"
            } else if prev == "c'est" && a == "à" && b == "dire" {
                family = "c'est-à-dire"
            } else if b == "t" && ["il", "elle", "on"].contains(next) && ["a", "e"].contains(lastOfA) {
                family = "inversion"
            } else if a == "t" && ["il", "elle", "on"].contains(b) && ["a", "e"].contains(lastOfPrev) {
                family = "inversion"
            } else if inversion.contains("\(a) \(b)") && !subjects.contains(prev) && !inversionBeforeStop.contains(prev)
                && !inversionAfterStop.contains(next) && !finite.contains(next)
            {
                family = "inversion"
            } else if imperatives.contains("\(a)-\(b)") && !subjects.contains(prev)
                // « allez y habiter »: y belongs to the verb after.
                && !(b == "y" && ["er", "ir", "re", "oir"].contains(where: next.hasSuffix))
            {
                family = "inversion"
            } else if ceThat.contains(a) && (b == "là" || b == "ci") && !laAfter.contains(next) {
                family = "là-ci"
            } else if a == "là" && laAfter.contains(b) && free {
                family = "là-ci"
            } else if a == "ci" && ciAfter.contains(b) && free {
                family = "là-ci"
            } else if (b == "là" || b == "ci") && demonstratives.contains(prev) && !ceNStop.contains(a)
                && !laAfter.contains(next) && !ceNAfterStop.contains(next) && !placing.contains(at(i - 2))
            {
                family = "là-ci"
            } else if memePronouns.contains(a) && (b == "même" || b == "mêmes") && !memeAfterStop.contains(next) {
                family = "même"
            } else if a == "dix" && ["sept", "huit", "neuf", "septième", "huitième", "neuvième"].contains(b) {
                family = "number"
            } else if tens.contains(a) && (units.contains(b) || unitOrdinals.contains(b)) {
                family = "number"
            } else if a == "soixante" && (teens.contains(b) || teenOrdinals.contains(b)) {
                family = "number"
            } else if a == "quatre" && ["vingt", "vingts", "vingtième"].contains(b) {
                family = "number"
            } else if a == "vingt" && prev == "quatre"
                && (units.contains(b) || teens.contains(b) || unitOrdinals.contains(b) || teenOrdinals.contains(b)
                    || b == "un" || b == "unième")
            {
                family = "number"
            } else if fixedHas(a, b) || fixedHas(elided(a), b) || (i + 2 < n && fixedHas(a, b, next))
                || (i > 0 && fixedHas(prev, a, b))
            {
                family = "fixed"
            }
            out[i] = family
        }
        return out
    }

    /// Whether a fixed word joined at `i` writes its two words there with a capital (« États-Unis »).
    public static func capitals(_ words: [String], _ i: Int) -> (Bool, Bool) {
        for start in [i - 1, i] where start >= 0 {
            for size in [3, 2] where start + size <= words.count && start <= i && i < start + size - 1 {
                let key = words[start..<start + size].enumerated().map { $0 == 0 ? elided($1) : $1 }
                if let parts = fixed[key.joined(separator: " ")] {
                    let first = parts[i - start].first?.isUppercase == true
                    let second = parts[i - start + 1].first?.isUppercase == true
                    return (first, second)
                }
            }
        }
        return (false, false)
    }
}
