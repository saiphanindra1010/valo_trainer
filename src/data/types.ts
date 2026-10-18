export type MatchOutcome = 'win' | 'loss' | 'draw' | 'unknown';

export type QueueClass = 'standard' | 'swiftplay' | 'deathmatch' | 'other';

export interface DeathDetail {
  x: number;
  y: number;
  timeInRoundMs: number;
  round: number;
  callout?: string | null;
  /** World-space distance to the nearest callout centre. */
  calloutDistance?: number;
  viewRadians?: number;
  weapon?: string | null;
  weaponId?: string | null;
  /** v4 kill feed data does not expose this. Kept optional for future sources. */
  headshot?: boolean;
  reason?: string;
  killerName?: string;
  killerPuuid?: string;
  killerAgent?: string | null;
  killerTeam?: string | null;
  assistants?: number;
}

export type BuyType = 'pistol' | 'eco' | 'force' | 'full' | 'unknown';
export type Side = 'attack' | 'defense' | 'unknown';

export interface RoundDetail {
  round: number;
  won: boolean;
  side: Side;
  buyType: BuyType;
  teamLoadout: number | null;
  myLoadout: number | null;
  myKills: number;
  myDeaths: number;
  myAssists: number;
  myDamageToPlayers: number | null;
  firstBlood: boolean;
  firstDeath: boolean;
  deathTraded: boolean;
  kast: boolean;
  plant: boolean;
  plantSite: string | null;
  defuse: boolean;
  clutch: boolean;
  ace: boolean;
  result: string | null;
  ceremony: string | null;
}

export interface MatchDetail {
  matchId: string;
  puuid: string;
  team: 'red' | 'blue' | 'unknown';
  agent: string;
  rank: string | null;
  rounds: RoundDetail[];
  sideSplit: {
    attack: { wins: number; losses: number };
    defense: { wins: number; losses: number };
  };
  firstBloods: number;
  firstDeaths: number;
  tradeKills: number;
  tradedDeaths: number;
  untradedDeaths: number;
  multikills: { double: number; triple: number; quad: number; ace: number };
  plants: number;
  defuses: number;
  clutches: number;
  aces: number;
  deaths: DeathDetail[];
  /** Weapons you got kills with, parsed from the v4 kill feed. */
  killWeapons: { weapon: string; kills: number }[];
  myStats: {
    kills: number;
    deaths: number;
    assists: number;
    /** Riot's combat score (the numerator for ACS). */
    combatScore: number;
    damageDealt: number;
    damageReceived: number;
    headshotHits: number;
    bodyshotHits: number;
    legshotHits: number;
    abilityCasts: number;
  };
  economy: { spent: number | null; loadoutAvg: number | null };
  buyStats: Record<Exclude<BuyType, 'unknown'>, { rounds: number; wins: number }>;
  /** Riot's v4 team list for this match (usually the player's team and the opponent). */
  teamScore: { red: number; blue: number } | null;
}

export interface LiteMatch {
  id: string;
  map: string;
  agent: string;
  mode: string;
  queueClass: QueueClass;
  kills: number;
  deaths: number;
  assists: number;
  /** Total combat score as returned by Henrik's stored-matches endpoint. */
  score: number;
  rounds?: number;
  won: boolean | null;
  outcome: MatchOutcome;
  startedAt: string;
  puuid?: string;
  team?: 'red' | 'blue' | 'unknown';
  roundScores?: { red: number; blue: number };
  tier?: number | null;
  rank?: string | null;
  isRemake?: boolean;
  detail?: MatchDetail | null;
  /** Kept for rendering; mirrors detail.deaths when available. */
  deathsDetail?: DeathDetail[];
}

export interface MapRecord {
  map: string;
  games: number;
  wins: number;
  losses: number;
  draws: number;
  /** Win rate excluding draws. Null when every game was a draw or undecided. */
  wr: number | null;
}

export interface AgentRecord {
  agent: string;
  games: number;
  wins: number;
  losses: number;
  draws: number;
  kills: number;
  deaths: number;
  kd: number;
  /** Win rate excluding draws. Null when every game was a draw or undecided. */
  wr: number | null;
}

export interface PlayerSummary {
  games: number;
  wins: number;
  losses: number;
  draws: number;
  unknowns: number;
  kills: number;
  deaths: number;
  assists: number;
  kd: number;
  kda: number;
  /** Total combat score / total rounds. Null when rounds are unavailable. */
  avgCombatScore: number | null;
  maps: MapRecord[];
  agents: AgentRecord[];
  lastMatch: LiteMatch | null;
  /** Wins / (wins + losses), draws excluded. Null when no game was decided. */
  winRate: number | null;
  kdWins: number | null;
  kdLosses: number | null;
  avgKills: number;
  avgDeaths: number;
  avgAssists: number;
  timing: {
    avgDeathSec: number | null;
    earlyDeathPct: number | null;
    sampleDeaths: number;
    sampleGames: number;
  };
  streak: string;
  closeLosses: number;
  stompLosses: number;
  closeWins: number;
  stompWins: number;
  rank: string | null;
}

export interface ExcludedMode {
  mode: string;
  count: number;
  reason: 'non-standard' | 'remake';
}

export interface FetchResult {
  riotId: string;
  affinity: string | null;
  matches: LiteMatch[];
  isDemo: boolean;
  /** Number of standard matches requested by the user. */
  requested: number;
  fetchedAt: string;
  excluded: ExcludedMode[];
  /** How many of the matches above have v4 detail attached. */
  detailMatches: number;
  /** How many matches we attempted to enrich. */
  detailRequested: number;
  note?: string;
}
