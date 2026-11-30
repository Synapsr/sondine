# Appels téléphoniques : exploration

Statut : exploration, 2026-11-30. Ce qui en a été décidé le même jour est
dans l'ADR 036, amendement du 2026-11-30 : l'app Téléphone du Mac est une
app d'appel, les appels d'Apple sont dits « Appel iPhone » ou « Appel
FaceTime », un seul appel pour tous leurs processus, et l'îlot rappelle
« Prévenez votre interlocuteur ». Le reste n'est pas décidé ; une décision
prise à partir de ce document aura son ADR.

## La question

Granola transcrit des appels téléphoniques passés depuis son propre clavier
sur iPhone : en sortant seulement, par internet, en présentant le numéro
vérifié de l'utilisateur ([doc Granola](https://docs.granola.ai/help-center/ios/phone-calls)).
iOS ne laisse aucune app tierce entendre un appel cellulaire qui ne passe
pas par elle ; l'ADR 032 le note déjà (« No public API records a cellular
call »). Cette voie fait passer l'audio par un opérateur et des serveurs,
contre la priorité « local seulement ». Téo a choisi d'explorer d'abord deux
pistes locales.

## Recommandation

1. **Piste A : c'est la voie, et elle est en place.** Un appel de l'iPhone
   pris sur le Mac (app Téléphone, `com.apple.mobilephone`, ou FaceTime)
   passe par des processus d'appel que Sondine connaît (`avconferenced`,
   `callservicesd`) : le micro du Mac et le son de ces processus sont captés
   comme pour un appel FaceTime. Le reste ne se règle qu'avec le journal d'un
   vrai appel (liste ci-dessous).
2. **Piste B : pas pour Téo.** L'enregistrement d'appel d'iOS n'est pas
   disponible en France ni dans l'Union européenne, et il se lance à la main,
   appel par appel. Elle ne vaudrait que pour un utilisateur hors de l'UE ;
   rien n'est à construire maintenant.
3. **Le clavier à la Granola reste pour plus tard,** en option payante du
   Cloud. Son vrai obstacle en France n'est pas le code mais la présentation
   du numéro (authentification des numéros, ARCEP) et le statut d'opérateur.

## Piste A : les appels de l'iPhone sur le Mac

### Ce que dit le code

- **Les appels sont reconnus par processus, pas par app affichée.**
  `CallPolicy.source` prend un processus dont l'entrée tourne : une app de
  `AttributionPolicy.callApps`, un démon d'appel de la table de
  `ProcessResolver.daemons` (`avconferenced`, `callservicesd`), ou un
  navigateur qui joue du son. L'app FaceTime elle-même ne tient en général
  pas le micro : c'est `avconferenced`.
- **L'app Téléphone de macOS 27** : `/System/Applications/Phone.app`,
  identifiant `com.apple.mobilephone` (lu sur ce Mac, macOS 27.2.1). Elle
  n'était dans aucune liste : si elle tenait le micro elle-même, Sondine la
  prenait pour une app qui écoute (`ListenPolicy`), que core peut classer
  comme dictée. Elle est maintenant une app d'appel.
- **Le son des deux côtés.** La voix de l'utilisateur : le micro que Sondine
  ouvre lui-même (le micro intégré, ou celui épinglé), indépendant de celui
  de l'appel. La voix de l'autre : la sortie du démon, prise par la prise
  globale `system:other` ou par la piste de son app (ADR 026 : les démons
  d'appel ont leur piste, seuls les sons système n'en ont pas). C'est le
  même chemin qu'un appel FaceTime, déjà en service.
- **Le nom.** Avant, l'îlot disait le nom du démon (« Appel FaceTime call »,
  « Appel iPhone call relay »), sans icône. Core dit maintenant « Appel
  iPhone » pour `callservicesd` et l'app Téléphone, « Appel FaceTime » pour
  `avconferenced` et l'app FaceTime, avec l'icône de l'app Téléphone ou de
  FaceTime ; une conversation fait de même (`packages/db/src/call-apps.ts`).
- **Un seul appel.** L'aide fond les processus d'appel d'Apple en un appel
  (`CallPolicy.merged`) : il garde le processus avec lequel il a commencé
  tant qu'un de ces processus tient une entrée, et commence avec un
  processus de l'iPhone quand il y en a un. Core cherche l'enregistrement et
  la voix de l'autre côté dans tous ces processus (`callAppGroup`), puisque
  l'appel et son son peuvent venir de deux processus différents.

### Risques

- **« Appel FaceTime » pour un appel de l'iPhone**, si `avconferenced` prend
  l'entrée avant `callservicesd` ou l'app Téléphone, ou si ceux-ci n'en
  prennent jamais. Seul un vrai appel le dira.
- **Un appel FaceTime et un appel de l'iPhone en même temps** ne font qu'un
  appel. C'est rare ; c'est le prix du regroupement.
- **Un casque Bluetooth.** Sondine n'ouvre jamais un micro Bluetooth
  lui-même : avec des AirPods, la voix de l'utilisateur n'arrive que par ce
  que le micro du Mac entend de la pièce. C'est déjà vrai pour FaceTime.
- **Juridique.** Rien n'annonce l'enregistrement à l'autre personne, à la
  différence de l'enregistrement d'iOS. En France, enregistrer des paroles
  privées sans le consentement de leur auteur est puni (code pénal,
  art. 226-1) ; le consentement n'est présumé que si l'enregistrement se fait
  « au vu et au su » de la personne. Le consentement est à l'utilisateur
  (ADR 012) ; l'îlot le lui rappelle pendant tout appel que Sondine peut
  enregistrer (ADR 036).

### À vérifier pendant un vrai appel (jamais demandé à Téo)

Le journal de l'aide (`call`, `call.seen`, `listen`, résolution des
processus) d'un appel passé puis d'un appel reçu sur le Mac suffit :

1. Quels processus tiennent l'entrée et la sortie : `avconferenced`,
   `callservicesd`, `Phone`, plusieurs ; dans quel ordre.
2. Un seul appel dans l'îlot, nommé « Appel iPhone », avec l'icône de l'app
   Téléphone ; aucun `listen` parasite.
3. Le niveau de la voix distante sur sa piste et l'écho sur le micro
   (haut-parleurs du Mac), puis la qualité de la transcription ; les voix
   de l'autre côté suggérées (ADR 025).
4. Un appel repris sur l'iPhone en cours de route : la fin de l'appel au
   bout de 10 s.
5. Le même avec FaceTime audio, et avec des AirPods.

## Piste B : l'enregistrement d'appel d'iOS

### Ce qu'iOS donne

- **Pas en France ni dans l'UE.** L'enregistrement d'appel d'iOS 18.1 et
  suivants n'y est pas proposé : le bouton n'apparaît pas sur un iPhone
  réglé pour la France. iGeneration le constatait en mai 2025, MacObserver
  le dit encore pour iOS 27, des fils de la communauté Apple aussi. Ils
  citent la page de disponibilité des fonctions d'Apple, qui range l'UE
  parmi les régions où il « n'est pas disponible pour le moment » ; cette
  page n'a pas été lue directement ici, et Apple ne donne pas de raison.
- **Appel par appel.** Là où il existe, il faut toucher le bouton
  d'enregistrement à chaque appel ; aucun réglage n'enregistre tout. Tous les
  participants entendent une annonce. L'audio et la transcription vont dans
  Notes, dossier « Enregistrements d'appels ».
- **L'audio sort** par le menu « … » de l'enregistrement : « Enregistrer
  l'audio dans Fichiers », en `.m4a`, ou par la feuille de partage. Des
  rapports d'utilisateurs (Apple Community, 2024-2025) disent que l'export
  échoue parfois sur des appels longs (45 à 60 min).

### Si un jour elle sert (hors de l'UE)

- **Sans code** : exporter vers Fichiers, envoyer au Mac, glisser le fichier
  dans Sondine : un enregistrement importé (ADR 021), transcrit localement.
- **Le parcours propre** : « Importer un appel » dans Sondine iPhone
  (sélecteur de fichiers, date modifiable), le fichier décodé puis réécrit
  par l'écrivain existant (`AssetPartWriter`) avec l'en-tête Sondine, envoyé
  par la synchro (`phone-inbox`, puis `import-audio.ts`). Il manque la
  lecture d'un fichier choisi, un en-tête v2 qui dise l'origine
  (`"origin": "call-recording"`) avec ses fixtures, un contexte `call` sur le
  Mac, et plus tard une extension de partage (groupe d'apps, nouvelle
  cible). Environ 3 à 4 jours, plus 1 à 2 pour l'extension.
- **À vérifier avec un vrai fichier** : le format exact (`afinfo`), mono ou
  stéréo (un canal par côté donnerait « Moi » sans deviner), une date de
  début dans les métadonnées, l'export d'un appel de plus de 45 min.

## Pour mémoire : un clavier d'appel à la Granola

Rien n'est construit. Ce que demanderait une option payante du Cloud :

- **Prestataire** de téléphonie avec SDK iOS (CallKit, PushKit pour les
  appels) et numéros en France : Twilio, Vonage, Telnyx… L'audio passe par
  lui. Il pourrait rester transcrit sur l'iPhone, puisque l'app tient alors
  la session audio : le prestataire transporte, n'enregistre rien.
- **Serveur** : jetons d'accès du prestataire, vérification du numéro de
  l'utilisateur, facturation à la minute (ADR 047). Coût : quelques centimes
  la minute vers un mobile français, à chiffrer, plus le serveur.
- **Présentation du numéro** : depuis 2024 les opérateurs français
  authentifient les numéros présentés (mécanisme de l'ARCEP). Présenter le
  numéro mobile de l'utilisateur depuis un tiers risque d'être bloqué ou
  signalé ; à faire confirmer par le prestataire avant tout.
- **Statut** : revendre des appels peut faire de Synapsr un opérateur à
  déclarer à l'ARCEP, avec ses obligations (appels d'urgence renvoyés au
  clavier d'iOS, réquisitions).
- **Consentement** : une annonce au début de chaque appel (« Cet appel est
  transcrit »), comme iOS, pour que le consentement soit présumé
  (art. 226-1). Dans l'UE, la transcription est un traitement de données de
  la personne appelée : information, base légale et droit d'opposition.
- **À changer** : ADR 002 (une exception réseau de plus), `docs/network.md`
  (une ligne : le prestataire, ce qui part, ce qu'il garde), ADR 047 (un
  produit à la minute), ADR 012 (l'annonce), et un nouvel ADR.

## Sources

- [Granola, Phone calls](https://docs.granola.ai/help-center/ios/phone-calls)
- [iGeneration, « iOS 18 n'a toujours pas l'enregistrement et la transcription des appels en Europe », mai 2025](https://www.igen.fr/ios/2025/05/ios-18-na-toujours-pas-lenregistrement-et-la-transcription-des-appels-en-europe-149981)
- [MacObserver, « iOS 27 call recording is still unavailable in the EU, Russia and Turkey »](https://www.macobserver.com/?p=494118)
- [Apple Community, « Call recording is not available on my iPhone 14 Pro Max after iOS 18.1 update »](https://discussions.apple.com/thread/255822455)
- [Apple Community, « European Union Call Recording Solution? »](https://discussions.apple.com/thread/255982097)
- [Apple, enregistrer un appel sur iPhone](https://support.apple.com/guide/iphone/iph831c37815/ios)
- [Apple Community, export des enregistrements d'appel depuis Notes](https://discussions.apple.com/thread/255912772)
- [Engadget, How to record a phone call on an iPhone](https://www.engadget.com/mobile/smartphones/how-to-record-a-phone-call-on-an-iphone-120058707.html)
- [CNIL, l'écoute et l'enregistrement des appels sur le lieu de travail](https://www.cnil.fr/fr/lecoute-et-lenregistrement-des-appels-sur-le-lieu-de-travail)
- Code pénal, art. 226-1 et 226-2
