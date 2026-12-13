// Onboarding logic for the first-launch assistant (issue #53).
//
// Pure functions only: no I/O, no network, no filesystem. The setup routes
// (src/server.ts) and userconfig will call into this module in a follow-up;
// nothing here changes visible behaviour yet.
//
// Principles, same as the rest of the app:
// - local first, read-only by default, validation before any outgoing action;
// - plain-language messages (FR/EN), never echo a raw provider error back
//   to the user (it may contain a key or a token);
// - never start an install or a model download from here: recommend only,
//   the user decides.

export type OnboardingLang = 'fr' | 'en';

export type ProfileId =
  | 'artisan'
  | 'commercant'
  | 'eglise-association'
  | 'famille'
  | 'developpeur';

export interface StartProfile {
  id: ProfileId;
  /** Display name per language. */
  label: Record<OnboardingLang, string>;
  /** One plain sentence: who this profile is for. */
  description: Record<OnboardingLang, string>;
  /**
   * Built-in skills suggested as active for this profile. Only skills that
   * already ship with the app are listed; the one-click catalogue (#55)
   * will extend this later. Activation stays the user's explicit choice.
   */
  suggestedSkills: string[];
  /** Tone instruction seed for the agent, per language. */
  tone: Record<OnboardingLang, string>;
  /** Simple UI for non-technical profiles, advanced for developers. */
  uiMode: 'simple' | 'advanced';
  /** Default language proposed at first launch. */
  defaultLang: OnboardingLang;
}

export const START_PROFILES: StartProfile[] = [
  {
    id: 'artisan',
    label: { fr: 'Artisan', en: 'Tradesperson' },
    description: {
      fr: 'Plombier, électricien, menuisier… : devis, demandes clients et suivi de chantiers.',
      en: 'Plumber, electrician, carpenter…: quotes, customer requests and job follow-up.',
    },
    suggestedSkills: ['whatsapp-recap', 'research'],
    tone: {
      fr: 'Parle simplement et concrètement, comme à un artisan débordé : réponses courtes, actions claires, aucun jargon.',
      en: 'Speak simply and concretely, as to a busy tradesperson: short answers, clear actions, no jargon.',
    },
    uiMode: 'simple',
    defaultLang: 'fr',
  },
  {
    id: 'commercant',
    label: { fr: 'Commerçant', en: 'Shopkeeper' },
    description: {
      fr: 'Boutique, restaurant, services : clients, avis, présence en ligne et demandes du quotidien.',
      en: 'Shop, restaurant, services: customers, reviews, online presence and day-to-day requests.',
    },
    suggestedSkills: ['whatsapp-recap', 'research'],
    tone: {
      fr: 'Ton chaleureux et efficace, orienté client : propose des réponses prêtes à relire, ne rien envoyer sans validation.',
      en: 'Warm and efficient, customer-oriented: draft replies ready to review, never send without approval.',
    },
    uiMode: 'simple',
    defaultLang: 'fr',
  },
  {
    id: 'eglise-association',
    label: { fr: 'Église / association', en: 'Church / non-profit' },
    description: {
      fr: 'Groupes, bénévoles et annonces : récaps de discussions et réponses à préparer.',
      en: 'Groups, volunteers and announcements: discussion recaps and draft replies.',
    },
    suggestedSkills: ['whatsapp-recap'],
    tone: {
      fr: 'Ton bienveillant et organisé : récapitule, trie l’urgent, propose des réponses que l’utilisateur envoie lui-même.',
      en: 'Kind and organised: summarise, sort out what is urgent, draft replies the user sends themselves.',
    },
    uiMode: 'simple',
    defaultLang: 'fr',
  },
  {
    id: 'famille',
    label: { fr: 'Famille / personnel', en: 'Family / personal' },
    description: {
      fr: 'Usage personnel et familial : questions du quotidien, recherches, organisation.',
      en: 'Personal and family use: everyday questions, research, organisation.',
    },
    suggestedSkills: ['research'],
    tone: {
      fr: 'Ton simple et patient, comme pour quelqu’un qui découvre l’IA : explique sans jargon, une étape à la fois.',
      en: 'Simple and patient, as for someone discovering AI: explain without jargon, one step at a time.',
    },
    uiMode: 'simple',
    defaultLang: 'fr',
  },
  {
    id: 'developpeur',
    label: { fr: 'Développeur', en: 'Developer' },
    description: {
      fr: 'Code, revue de changements, notes de version et recherche technique.',
      en: 'Code, change reviews, release notes and technical research.',
    },
    suggestedSkills: ['code-review', 'release-notes', 'research'],
    tone: {
      fr: 'Réponses techniques et directes, avec fichiers et lignes cités quand c’est pertinent.',
      en: 'Technical, direct answers, citing files and lines when relevant.',
    },
    uiMode: 'advanced',
    defaultLang: 'fr',
  },
];

export function getStartProfile(id: string): StartProfile | null {
  return START_PROFILES.find((p) => p.id === id) ?? null;
}

// ---------------------------------------------------------------------------
// Provider errors, in plain language
// ---------------------------------------------------------------------------

export type ProviderErrorKind =
  | 'invalid-key'
  | 'quota'
  | 'rate-limit'
  | 'network'
  | 'model-not-found'
  | 'ollama-unreachable'
  | 'unknown';

export interface ProviderErrorMessage {
  kind: ProviderErrorKind;
  /** What happened, in one plain sentence. Never contains the raw error. */
  message: string;
  /** What the user can do next. */
  hint: string;
}

const ERROR_TEXT: Record<
  ProviderErrorKind,
  Record<OnboardingLang, { message: string; hint: string }>
> = {
  'invalid-key': {
    fr: {
      message: 'La clé API semble invalide ou incomplète.',
      hint: 'Vérifie que tu as copié la clé entière, sans espace au début ou à la fin, puis réessaie.',
    },
    en: {
      message: 'The API key looks invalid or incomplete.',
      hint: 'Check that you copied the whole key, with no space at the start or end, then try again.',
    },
  },
  quota: {
    fr: {
      message: 'Le quota ou le crédit de ce compte est épuisé.',
      hint: 'Vérifie ton solde chez le fournisseur, ou choisis un autre fournisseur / un modèle local gratuit.',
    },
    en: {
      message: 'This account’s quota or credit is used up.',
      hint: 'Check your balance with the provider, or pick another provider / a free local model.',
    },
  },
  'rate-limit': {
    fr: {
      message: 'Trop de demandes en peu de temps : le fournisseur demande une pause.',
      hint: 'Attends une minute puis réessaie.',
    },
    en: {
      message: 'Too many requests in a short time: the provider asks for a pause.',
      hint: 'Wait a minute, then try again.',
    },
  },
  network: {
    fr: {
      message: 'Impossible de joindre le fournisseur : problème de connexion.',
      hint: 'Vérifie ta connexion internet, puis réessaie.',
    },
    en: {
      message: 'Could not reach the provider: connection problem.',
      hint: 'Check your internet connection, then try again.',
    },
  },
  'model-not-found': {
    fr: {
      message: 'Ce modèle n’existe pas chez ce fournisseur, ou n’est pas accessible avec ta clé.',
      hint: 'Choisis un autre modèle dans la liste proposée.',
    },
    en: {
      message: 'This model does not exist at this provider, or is not available with your key.',
      hint: 'Pick another model from the list.',
    },
  },
  'ollama-unreachable': {
    fr: {
      message: 'Ollama ne répond pas sur cet ordinateur.',
      hint: 'Lance l’application Ollama, ou choisis une clé API à la place. Rien n’est installé sans ton accord.',
    },
    en: {
      message: 'Ollama is not responding on this computer.',
      hint: 'Start the Ollama app, or use an API key instead. Nothing is installed without your consent.',
    },
  },
  unknown: {
    fr: {
      message: 'Quelque chose n’a pas marché, sans cause claire.',
      hint: 'Réessaie ; si ça persiste, note le fournisseur choisi et signale le problème.',
    },
    en: {
      message: 'Something went wrong, with no clear cause.',
      hint: 'Try again; if it persists, note the chosen provider and report the problem.',
    },
  },
};

/**
 * Classify a raw provider error (HTTP status and/or message) into a kind.
 * The raw text is only inspected, never returned: it may embed secrets.
 */
export function classifyProviderError(input: {
  status?: number | null;
  message?: string | null;
  provider?: string | null;
}): ProviderErrorKind {
  const status = input.status ?? null;
  const text = (input.message ?? '').toLowerCase();
  const provider = (input.provider ?? '').toLowerCase();

  if (
    provider === 'ollama' &&
    (status === null || status === 0) &&
    /econnrefused|fetch failed|network|unreachable|not running/.test(text)
  ) {
    return 'ollama-unreachable';
  }
  if (status === 401 || status === 403) return 'invalid-key';
  if (
    /invalid api key|invalid_api_key|incorrect api key|unauthorized|authentication|api key not valid/.test(
      text
    )
  ) {
    return 'invalid-key';
  }
  if (status === 429) {
    return /quota|billing|credit|insufficient/.test(text) ? 'quota' : 'rate-limit';
  }
  if (/insufficient_quota|quota|billing|out of credits|payment required/.test(text)) {
    return 'quota';
  }
  if (/rate limit|too many requests/.test(text)) return 'rate-limit';
  if (
    status === 404 ||
    /model.*(not found|does not exist|not available)|no such model|unknown model/.test(text)
  ) {
    return 'model-not-found';
  }
  if (
    status === null &&
    /econnrefused|enotfound|etimedout|fetch failed|network|dns|socket/.test(text)
  ) {
    return provider === 'ollama' ? 'ollama-unreachable' : 'network';
  }
  if (status !== null && status >= 500) return 'network';
  return 'unknown';
}

export function providerErrorMessage(
  input: { status?: number | null; message?: string | null; provider?: string | null },
  lang: OnboardingLang
): ProviderErrorMessage {
  const kind = classifyProviderError(input);
  const text = ERROR_TEXT[kind][lang];
  return { kind, message: text.message, hint: text.hint };
}

// ---------------------------------------------------------------------------
// Ollama model recommendation
// ---------------------------------------------------------------------------

export interface OllamaRecommendation {
  /** Recommended model tag, or null when the machine is too small. */
  model: string | null;
  /** True when the model still needs downloading (user consent required). */
  needsPull: boolean;
  /** Approximate download size in GB, when a pull is needed. */
  approxSizeGb: number | null;
  /** Plain-language explanation, per language. */
  reason: Record<OnboardingLang, string>;
}

interface OllamaTier {
  minRamGb: number;
  model: string;
  approxSizeGb: number;
}

// Conservative tiers: leave room for the OS and the app itself.
const OLLAMA_TIERS: OllamaTier[] = [
  { minRamGb: 32, model: 'qwen2.5:14b', approxSizeGb: 9 },
  { minRamGb: 16, model: 'llama3.1:8b', approxSizeGb: 4.7 },
  { minRamGb: 8, model: 'llama3.2:3b', approxSizeGb: 2 },
];

/**
 * Recommend a local model from the machine's RAM and the models already
 * installed. An already-installed model always wins over a download.
 * Recommendation only: pulling a model needs the user's explicit consent.
 */
export function recommendOllamaModel(input: {
  totalRamGb: number;
  installedModels?: string[];
}): OllamaRecommendation {
  const installed = (input.installedModels ?? []).filter((m) => m.trim() !== '');
  const tier = OLLAMA_TIERS.find((t) => input.totalRamGb >= t.minRamGb) ?? null;

  if (installed.length > 0) {
    // Prefer the tier model if present, else the first installed model.
    const chosen =
      tier && installed.includes(tier.model) ? tier.model : installed[0];
    return {
      model: chosen,
      needsPull: false,
      approxSizeGb: null,
      reason: {
        fr: `« ${chosen} » est déjà installé sur cet ordinateur : aucun téléchargement nécessaire.`,
        en: `“${chosen}” is already installed on this computer: no download needed.`,
      },
    };
  }

  if (!tier) {
    return {
      model: null,
      needsPull: false,
      approxSizeGb: null,
      reason: {
        fr: 'Cet ordinateur a peu de mémoire pour un modèle local confortable. Une clé API (parfois gratuite) donnera un meilleur résultat.',
        en: 'This computer has little memory for a comfortable local model. An API key (sometimes free) will give a better result.',
      },
    };
  }

  return {
    model: tier.model,
    needsPull: true,
    approxSizeGb: tier.approxSizeGb,
    reason: {
      fr: `Avec ${Math.round(input.totalRamGb)} Go de mémoire, « ${tier.model} » (environ ${tier.approxSizeGb} Go à télécharger) est un bon équilibre. Le téléchargement ne démarre qu’avec ton accord.`,
      en: `With ${Math.round(input.totalRamGb)} GB of memory, “${tier.model}” (about ${tier.approxSizeGb} GB to download) is a good balance. The download only starts with your consent.`,
    },
  };
}
