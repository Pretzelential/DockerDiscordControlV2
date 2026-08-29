import { upstreamFailure } from '../core/errors.js';
import type { Logger } from '../logger.js';

const API = 'https://discord.com/api/v10';

export interface GuildOption {
  id: string;
  name: string;
  iconUrl: string | null;
}

export interface ChannelOption {
  id: string;
  name: string;
  /** Discord channel type; we only offer text-capable ones. */
  type: number;
  parentName: string | null;
}

export interface RoleOption {
  id: string;
  name: string;
  /** Decimal colour from Discord, 0 when unset. */
  color: number;
  position: number;
  managed: boolean;
}

export interface GuildMemberInfo {
  roleIds: string[];
  nickname: string | null;
}

/** Text channels a bot can post in. */
const TEXT_CHANNEL_TYPES = new Set([0, 5, 11, 12]);
const CATEGORY_TYPE = 4;

interface RawChannel {
  id: string;
  name: string;
  type: number;
  parent_id: string | null;
  position?: number;
}

/**
 * Thin Discord REST client used by the web UI to populate its pickers, so an
 * admin selects a guild / channel / role from a dropdown instead of pasting ids.
 *
 * Authenticates with the *bot* token, which means the OAuth login only needs the
 * `identify` scope — role lookups go through the bot, not the user's grant.
 */
export class DiscordRest {
  private readonly cache = new Map<string, { at: number; value: unknown }>();

  constructor(
    private readonly botToken: string,
    private readonly log: Logger,
    private readonly cacheTtlMs = 30_000,
  ) {}

  private async request<T>(path: string, cacheKey?: string): Promise<T> {
    if (cacheKey) {
      const hit = this.cache.get(cacheKey);
      if (hit && Date.now() - hit.at < this.cacheTtlMs) return hit.value as T;
    }

    let response: Response;
    try {
      response = await fetch(`${API}${path}`, {
        headers: { Authorization: `Bot ${this.botToken}` },
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      throw upstreamFailure(
        'Could not reach Discord.',
        error instanceof Error ? error.message : String(error),
      );
    }

    if (response.status === 429) {
      const retryAfter = response.headers.get('retry-after') ?? '?';
      throw upstreamFailure(`Discord rate limited this request. Retry after ${retryAfter}s.`);
    }
    if (!response.ok) {
      const body = await response.text().catch(() => '');
      this.log.warn({ path, status: response.status, body }, 'discord API error');
      throw upstreamFailure(`Discord returned ${response.status} for ${path}.`);
    }

    const value = (await response.json()) as T;
    if (cacheKey) this.cache.set(cacheKey, { at: Date.now(), value });
    return value;
  }

  invalidate(): void {
    this.cache.clear();
  }

  /** Guilds the bot has been invited to — the only guilds we can serve. */
  async listBotGuilds(): Promise<GuildOption[]> {
    const guilds = await this.request<{ id: string; name: string; icon: string | null }[]>(
      '/users/@me/guilds',
      'guilds',
    );
    return guilds
      .map((guild) => ({
        id: guild.id,
        name: guild.name,
        iconUrl: guild.icon
          ? `https://cdn.discordapp.com/icons/${guild.id}/${guild.icon}.png?size=64`
          : null,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async listTextChannels(guildId: string): Promise<ChannelOption[]> {
    const channels = await this.request<RawChannel[]>(
      `/guilds/${guildId}/channels`,
      `channels:${guildId}`,
    );

    const categories = new Map(
      channels.filter((channel) => channel.type === CATEGORY_TYPE).map((c) => [c.id, c.name]),
    );

    return channels
      .filter((channel) => TEXT_CHANNEL_TYPES.has(channel.type))
      .map((channel) => ({
        id: channel.id,
        name: channel.name,
        type: channel.type,
        parentName: channel.parent_id ? categories.get(channel.parent_id) ?? null : null,
      }))
      .sort(
        (a, b) =>
          (a.parentName ?? '').localeCompare(b.parentName ?? '') || a.name.localeCompare(b.name),
      );
  }

  async listRoles(guildId: string): Promise<RoleOption[]> {
    const roles = await this.request<
      { id: string; name: string; color: number; position: number; managed: boolean }[]
    >(`/guilds/${guildId}/roles`, `roles:${guildId}`);

    return roles
      .filter((role) => role.name !== '@everyone')
      .sort((a, b) => b.position - a.position)
      .map((role) => ({
        id: role.id,
        name: role.name,
        color: role.color,
        position: role.position,
        managed: role.managed,
      }));
  }

  /**
   * Roles a user currently holds. Returns null when they are not a member —
   * which must be treated as "no access", never as "no roles".
   */
  async getGuildMember(guildId: string, userId: string): Promise<GuildMemberInfo | null> {
    let response: Response;
    try {
      response = await fetch(`${API}/guilds/${guildId}/members/${userId}`, {
        headers: { Authorization: `Bot ${this.botToken}` },
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      throw upstreamFailure(
        'Could not reach Discord to check your roles.',
        error instanceof Error ? error.message : String(error),
      );
    }

    if (response.status === 404) return null;
    if (!response.ok) {
      const body = await response.text().catch(() => '');
      this.log.warn({ status: response.status, body }, 'discord member lookup failed');
      throw upstreamFailure(`Discord returned ${response.status} while checking your roles.`);
    }

    const member = (await response.json()) as { roles?: string[]; nick?: string | null };
    return { roleIds: member.roles ?? [], nickname: member.nick ?? null };
  }
}
