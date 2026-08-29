import { badRequest, upstreamFailure } from '../core/errors.js';

const API = 'https://discord.com/api/v10';

export interface DiscordIdentity {
  id: string;
  username: string;
  /** Discord's display name, falling back to the username. */
  displayName: string;
  avatarUrl: string | null;
}

export interface OAuthClient {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

/**
 * We request `identify` only. Role membership is read with the bot token via
 * `DiscordRest`, so the user never has to grant access to their guild list.
 */
const SCOPES = 'identify';

export function buildAuthorizeUrl(client: OAuthClient, state: string): string {
  const params = new URLSearchParams({
    client_id: client.clientId,
    redirect_uri: client.redirectUri,
    response_type: 'code',
    scope: SCOPES,
    state,
    prompt: 'none',
  });
  return `https://discord.com/oauth2/authorize?${params.toString()}`;
}

export async function exchangeCode(client: OAuthClient, code: string): Promise<string> {
  const body = new URLSearchParams({
    client_id: client.clientId,
    client_secret: client.clientSecret,
    grant_type: 'authorization_code',
    code,
    redirect_uri: client.redirectUri,
  });

  let response: Response;
  try {
    response = await fetch(`${API}/oauth2/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    throw upstreamFailure(
      'Could not reach Discord to complete sign-in.',
      error instanceof Error ? error.message : String(error),
    );
  }

  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    // 400 here is nearly always a redirect_uri mismatch, so name that directly.
    if (response.status === 400) {
      throw badRequest(
        'Discord rejected the sign-in. Confirm the redirect URI registered in the ' +
          'developer portal exactly matches this instance.',
        detail,
      );
    }
    throw upstreamFailure(`Discord returned ${response.status} during token exchange.`, detail);
  }

  const token = (await response.json()) as { access_token?: string };
  if (!token.access_token) throw upstreamFailure('Discord returned no access token.');
  return token.access_token;
}

export async function fetchIdentity(accessToken: string): Promise<DiscordIdentity> {
  let response: Response;
  try {
    response = await fetch(`${API}/users/@me`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    throw upstreamFailure(
      'Could not reach Discord to read your profile.',
      error instanceof Error ? error.message : String(error),
    );
  }

  if (!response.ok) {
    throw upstreamFailure(`Discord returned ${response.status} while reading your profile.`);
  }

  const user = (await response.json()) as {
    id: string;
    username: string;
    global_name?: string | null;
    avatar?: string | null;
  };

  return {
    id: user.id,
    username: user.username,
    displayName: user.global_name ?? user.username,
    avatarUrl: user.avatar
      ? `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png?size=64`
      : null,
  };
}

/** Convenience for the login and setup routes. */
export async function completeLogin(client: OAuthClient, code: string): Promise<DiscordIdentity> {
  return fetchIdentity(await exchangeCode(client, code));
}
