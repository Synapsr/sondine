# Appels téléphoniques : exploration

Statut : exploration, 2026-11-30. Rien n'est décidé ici, sauf le petit
correctif de la piste A (l'app Téléphone du Mac est une app d'appel). Une
décision prise à partir de ce document aura son ADR.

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

1. **Piste A d'abord : elle marche probablement déjà.** Un appel de l'iPhone
   pris sur le Mac (app Téléphone, `com.apple.mobilephone`, ou FaceTime)
   passe par les démons d'appel que Sondine connaît (`avconferenced`,
   `callservicesd`) : le micro du Mac et le son de ces processus sont captés
   comme pour un appel FaceTime. Le correctif de cette branche ajoute l'app
   Téléphone aux apps d'appel. Le reste ne se règle qu'avec le journal d'un
   vrai appel (liste ci-dessous).
2. **Piste B ensuite, en deux temps.** Aujourd'hui déjà, sans code : l'audio
   d'un appel enregistré par iOS sort de Notes en `.m4a` (« Enregistrer
   l'audio dans Fichiers ») et Sondine sur le Mac l'importe comme un
   enregistrement importé (ADR 021). Le parcours propre (« Importer un appel »
   sur l'iPhone, puis la synchro) coûte environ une semaine ; il vaut la peine
   si Téo s'en sert.
3. **Le clavier à la Granola reste pour plus tard,** en option payante du
   Cloud. Son vrai obstacle en France n'est pas le code mais la présentation
   du numéro (authentification des numéros, ARCEP) et le statut d'opérateur.

## Piste A : les appels de l'iPhone sur le Mac

### Ce que dit le code

- **Les appels sont reconnus par processus, pas par app affichée.**
  `CallPolicy.source` prend un processus dont l'entrée tourne : une app de
  `AttributionPolicy.callApps`, un démon d'appel de la table de
  `ProcessResolver.daemons` (`avconferenced` → « FaceTime call »,
  `callservicesd` → « iPhone call relay »), ou un navigateur qui joue du son.
  `com.apple.FaceTime` est dans la liste, mais l'app FaceTime elle-même ne
  tient en général pas le micro : c'est `avconferenced`.
- **L'app Téléphone de macOS 27** : `/System/Applications/Phone.app`,
  identifiant `com.apple.mobilephone` (lu sur ce Mac, macOS 27.2.1). Elle
  n'était dans aucune liste. Si elle tient le micro elle-même, Sondine la
  prenait pour une app qui écoute (`ListenPolicy`, `.app`), que core peut
  classer comme dictée, et ne proposait pas l'appel. **Correctif de cette
  branche** : elle rejoint `callApps`, avec un test du moteur (appel, jamais
  écoute).
- **Le son des deux côtés.** La voix de Téo : le micro que Sondine ouvre
  lui-même (le micro intégré, ou celui épinglé), indépendant de celui de
  l'appel. La voix de l'autre : la sortie du démon, prise par la prise
  globale `system:other` ou par la prise de son app (ADR 026 : les démons
  d'appel ont leur piste, seuls les sons système n'en ont pas). C'est le
  même chemin qu'un appel FaceTime, déjà en service.
- **L'îlot** reçoit un `call.seen` dont le nom est celui du démon :
  « Appel FaceTime call » ou « Appel iPhone call relay », en anglais, sans
  icône (aucune app derrière l'identifiant du démon). Avec l'app Téléphone
  tenant le micro, ce serait « Appel Téléphone » avec son icône.

### Risques

- **Deux appels pour un.** `CallTracker` compte un appel par identifiant :
  si `avconferenced` et `callservicesd` tiennent tous deux une entrée, l'îlot
  voit deux appels (deux offres, deux fins). À vérifier sur un vrai appel ;
  le remède serait de fondre les démons d'appel en un seul appel.
- **Un casque Bluetooth.** Sondine n'ouvre jamais un micro Bluetooth
  lui-même : avec des AirPods, la voix de Téo n'arrive que par ce que le
  micro du Mac entend de la pièce. C'est déjà vrai pour FaceTime.
- **Juridique.** Rien n'annonce l'enregistrement à l'autre personne, à la
  différence de l'enregistrement d'iOS. En France, enregistrer des paroles
  privées sans le consentement de leur auteur est puni (code pénal,
  art. 226-1) ; le consentement n'est présumé que si l'enregistrement se fait
  « au vu et au su » de la personne. C'est déjà la règle de l'ADR 012 : le
  consentement est à l'utilisateur. Une idée à trancher : l'îlot rappelle
  « Prévenez votre interlocuteur » au début d'un appel téléphonique.

### À vérifier pendant un vrai appel (jamais demandé à Téo)

Le journal de l'aide (`call`, `call.seen`, `listen`, résolution des
processus) d'un appel passé puis d'un appel reçu sur le Mac suffit :

1. Quels processus tiennent l'entrée et la sortie : `avconferenced`,
   `callservicesd`, `Phone`, plusieurs ?
2. Un seul appel ou deux dans l'îlot ; un `listen` parasite ou non.
3. Le niveau de la voix distante sur sa piste et l'écho sur le micro
   (haut-parleurs du Mac), puis la qualité de la transcription.
4. Un appel repris sur l'iPhone en cours de route (la sortie du démon
   s'arrête : fin d'appel au bout de 10 s ?).
5. Le même avec FaceTime audio, et avec des AirPods.

Si (1) montre que seul un démon parle, l'étape suivante est de nommer l'appel
« Téléphone » avec l'icône de l'app quand l'app Téléphone est ouverte, et de
fondre les deux démons en un appel.

## Piste B : l'enregistrement d'appel d'iOS

### Ce qu'iOS donne

- Depuis iOS 18.1, l'app Téléphone enregistre un appel ; tous les
  participants entendent une annonce. L'audio et la transcription vont dans
  Notes, dossier « Enregistrements d'appels ».
- **L'audio sort** par le menu « … » de l'enregistrement : « Enregistrer
  l'audio dans Fichiers », en `.m4a`, ou par la feuille de partage. Des
  rapports d'utilisateurs (Apple Community, 2024-2025) disent que l'export
  échoue parfois sur des appels longs (45 à 60 min).
- Inconnu sans fichier réel : le codec et la fréquence (AAC probable), mono
  ou stéréo (les deux voix mêlées ou séparées), une date de début dans les
  métadonnées, le nom du fichier.

### Ce qui marche aujourd'hui

Exporter vers Fichiers, envoyer au Mac (AirDrop, iCloud Drive), puis
glisser le fichier dans Sondine : c'est un enregistrement importé
(ADR 021), transcrit localement, rangé dans « Importés », à l'heure du
fichier.

### Le parcours propre

1. **Notes** : « … » ▸ « Enregistrer l'audio dans Fichiers », ou
   « Partager » ▸ Sondine (étape 2).
2. **Sondine iPhone, « Importer un appel »** (Accueil) : sélecteur de
   fichiers audio, puis une feuille « Appel du 30 nov., 14:32 · 12 min »
   avec la date modifiable (préremplie par les métadonnées, sinon la date du
   fichier) et « Ajouter ». Le fichier est décodé et réécrit par l'écrivain
   existant (`AssetPartWriter`, `native/Sources/SondinePhone`), en 16 kHz
   mono avec l'en-tête Sondine : il devient un enregistrement du téléphone
   comme un autre, que la synchro envoie (`phone-inbox`, puis
   `apps/desktop/src/core/imports/import-audio.ts`), et que le téléphone
   efface une fois le Mac servi. Un rappel dit que l'original reste dans
   Notes.
3. **Extension de partage** (deuxième temps) : « Sondine » dans la feuille
   de partage de Notes. Elle copie le fichier dans un conteneur de groupe
   d'apps et ouvre l'app, qui le convertit : une extension a trop peu de
   mémoire pour une heure d'audio.
4. **Sur le Mac** : une conversation de contexte `call`, marquée
   « Appel iPhone », avec Today, le journal, les engagements et les voix
   (suggestions seulement, canal `phone`, ADR 030).

### Ce qui existe, ce qui manque

| Existe                                                  | Manque                                                                                                 |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Écrivain `.m4a` fragmenté avec en-tête                  | Lecture d'un fichier choisi (`AVAssetReader`), rééchantillonnage, bouton et feuille d'import           |
| File d'envoi, reprise, SHA-256, `phone_recordings`      | Rien                                                                                                   |
| Import d'un fichier à en-tête, « heure incertaine »     | En-tête v2 avec l'origine (`"origin": "call-recording"`), fixtures des deux côtés                      |
| Épisode `in_person` d'un enregistrement du téléphone    | Contexte `call` et sa marque pour cette origine (les règles de l'ADR 032 lisent déjà le type de piste) |
| Groupe de trousseau partagé avec l'extension de widgets | Groupe d'apps, cible d'extension de partage                                                            |

**Effort** : import dans l'app et en-tête v2, 3 à 4 jours avec les tests
(Swift, TypeScript, fixtures, traductions, note `changes/`) ; extension de
partage, 1 à 2 jours de plus ; `pnpm test:ios` et un passage TestFlight.

### Risques

- Juridique : faible, l'annonce d'iOS prévient tous les participants. Le
  contenu reste celui d'un tiers : mêmes règles de conservation (ADR 015).
- L'export de Notes peut échouer sur un long appel : rien à y faire côté
  Sondine.
- Une conversion d'une heure sur l'iPhone : quelques dizaines de secondes,
  à mesurer ; elle doit survivre à la mise en arrière-plan.

### À vérifier avec un vrai enregistrement d'appel

1. Le format exact exporté (`afinfo`), mono ou stéréo, et si chaque côté a
   son canal (ce qui donnerait « Moi » sans deviner).
2. La date de début dans les métadonnées.
3. L'export d'un appel de plus de 45 min.
4. La qualité de la transcription locale face à celle de Notes.

## Pour mémoire : un clavier d'appel à la Granola

Rien n'est construit. Ce que demanderait une option payante du Cloud :

- **Prestataire** de téléphonie avec SDK iOS (CallKit, PushKit pour les
  appels) et numéros en France : Twilio, Vonage, Telnyx… L'audio passe par
  lui. Il pourrait rester transcrit sur l'iPhone, puisque l'app tient
  alors la session audio : le prestataire transporte, n'enregistre rien.
- **Serveur** : jetons d'accès du prestataire, vérification du numéro de
  l'utilisateur, facturation à la minute (ADR 047). Coût : quelques
  centimes la minute vers un mobile français, à chiffrer, plus le serveur.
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
- [Apple, enregistrer un appel sur iPhone](https://support.apple.com/guide/iphone/iph831c37815/ios)
- [Apple Community, export des enregistrements d'appel depuis Notes](https://discussions.apple.com/thread/255912772)
- [Engadget, How to record a phone call on an iPhone](https://www.engadget.com/mobile/smartphones/how-to-record-a-phone-call-on-an-iphone-120058707.html)
- [CNIL, l'écoute et l'enregistrement des appels sur le lieu de travail](https://www.cnil.fr/fr/lecoute-et-lenregistrement-des-appels-sur-le-lieu-de-travail)
- Code pénal, art. 226-1 et 226-2
