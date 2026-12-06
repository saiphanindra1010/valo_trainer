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
  /** Living teammates at the kill-feed snapshot for this death. */
  teammatesAlive?: number;
  enemiesAlive?: number;
  /** Closest living teammate at the moment of death. */
  nearestTeammate?: {
    name: string;
    agent: string | null;
    distance: number;
    callout: string | null;
  } | null;
  /** Living teammates within the configured support radius at the moment of death. */
  teammatesInSupportRange?: number;
  /** A teammate was close enough to trade but the killer was not traded. */
  unavengedWithSupport?: boolean;
  /** True when this death happened after the spike was planted that round. */
  afterPlant?: boolean;
}

export type BuyType = 'pistol' | 'eco' | 'force' | 'full' | 'unknown';
export type Side = 'attack' | 'defense' | 'unknown';

export interface TeamTradeDetail {
  /** Team deaths recorded in the v4 kill feed (enemy-caused). */
  deaths: number;
  tradedDeaths: number;
  untradedDeaths: number;
  /** Team kills that avenged a teammate death within the trade window. */
  tradeKills: number;
  /** Deaths of everyone except the analysed player. */
  teammateDeaths: number;
  teammateTradedDeaths: number;
}

export interface TeamSupportDetail {
  /** Team deaths where at least one other living teammate was within support radius. */
  deathsWithSupport: number;
  /** Supported deaths where the killer was traded inside the window. */
  supportedDeathsTraded: number;
  /** Supported deaths where the killer was not traded. */
  supportedDeathsUntraded: number;
  /** Teammate deaths where the analysed player was alive and within support radius. */
  playerNearbyDeaths: number;
  /** Of those, the analysed player traded the killer. */
  playerNearbyTrades: number;
  /** Player deaths with no living teammate within support radius. */
  isolatedDeaths: number;
}

export interface TeammateContext {
  puuid: string;
  name: string;
  agent: string;
  kills: number;
  deaths: number;
  assists: number;
  /** Their deaths where another living teammate was within support radius. */
  deathsWithSupport: number;
  /** Their supported deaths that were traded. */
  supportedDeathsTraded: number;
  /** Their deaths where the analysed player was alive and within support radius. */
  deathsNearPlayer: number;
  /** Their deaths the analysed player traded. */
  playerTrades: number;
}

export interface RoundDetail {
  round: number;
  won: boolean;
  side: Side;
  buyType: BuyType;
  teamLoadout: number | null;
  enemyLoadout: number | null;
  myLoadout: number | null;
  myKills: number;
  myDeaths: number;
  myAssists: number;
  myDamageToPlayers: number | null;
  firstBlood: boolean;
  firstDeath: boolean;
  /** Any player on the analysed player's team got first blood this round. */
  teamFirstBlood: boolean;
  /** Any player on the analysed player's team had the first death this round. */
  teamFirstDeath: boolean;
  deathTraded: boolean;
  kast: boolean;
  plant: boolean;
  plantSite: string | null;
  /** Someone planted this round (not necessarily the analysed player). */
  planted: boolean;
  roundPlantSite: string | null;
  /** Spike plant time in round (ms), when the provider exposes it. */
  plantTimeMs: number | null;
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
  /** Valorant role (Duelist/Initiator/Controller/Sentinel) from valorant-api, when resolved. */
  agentRole: string | null;
  rank: string | null;
  rounds: RoundDetail[];
  sideSplit: {
    attack: { wins: number; losses: number };
    defense: { wins: number; losses: number };
  };
  firstBloods: number;
  firstDeaths: number;
  teamFirstBloods: number;
  teamFirstDeaths: number;
  teamTrades: TeamTradeDetail;
  teamSupport: TeamSupportDetail;
  teammates: TeammateContext[];
  tradeKills: number;
  tradedDeaths: number;
  untradedDeaths: number;
  multikills: { double: number; triple: number; quad: number; ace: number };
  plants: number;
  defuses: number;
  clutches: number;
  aces: number;
  /** Enemy deaths with a map location. */
  deaths: DeathDetail[];
  /** Self/environment deaths that Riot counted in the official death total. */
  selfDeaths: DeathDetail[];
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
  /** Percentile of the analysed player vs the other 9 lobby players (0-100). */
  lobby: { kdPercentile: number | null; acsPercentile: number | null };
  /** How many lobby players shared the analysed player's party_id (1 = solo queue). */
  partySize: number;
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
