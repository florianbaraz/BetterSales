/**
 * GitHub public REST API lookup for a lead — no scraping, no username guessing.
 * 1) users whose *public* email matches the lead email, else
 * 2) users whose public full name equals the lead name exactly.
 * A profile counts as first-party only when matched by email or when its
 * blog/company/email points at the lead's email domain.
 */
import {
  emailDomain,
  githubUserSearchUrl,
  normalizeText,
  type ScrapedDoc,
} from "./lead-sources.js";

const GITHUB_API = "https://api.github.com";

type GithubUser = {
  login: string;
  html_url: string;
  name?: string | null;
  company?: string | null;
  blog?: string | null;
  location?: string | null;
  email?: string | null;
  bio?: string | null;
  public_repos?: number;
  followers?: number;
  created_at?: string;
};

type GithubRepo = {
  name: string;
  description?: string | null;
  language?: string | null;
  fork?: boolean;
  stargazers_count?: number;
  topics?: string[];
};

function headers(): Record<string, string> {
  const h: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "BetterSales-research",
  };
  const token = process.env.GITHUB_TOKEN?.trim();
  if (token) h.Authorization = `Bearer ${token}`;
  return h;
}

async function getJson<T>(url: string, signal: AbortSignal): Promise<T> {
  const res = await fetch(url, { headers: headers(), signal });
  if (!res.ok) {
    throw new Error(`GitHub HTTP ${res.status} for ${url.replace(GITHUB_API, "")}`);
  }
  return (await res.json()) as T;
}

function profileText(user: GithubUser, repos: GithubRepo[]): string {
  const lines = [
    `GitHub profile: ${user.html_url}`,
    user.name ? `Name: ${user.name}` : null,
    user.bio ? `Bio: ${user.bio}` : null,
    user.company ? `Company: ${user.company}` : null,
    user.blog ? `Website: ${user.blog}` : null,
    user.location ? `Location: ${user.location}` : null,
    `Public repos: ${user.public_repos ?? 0} · Followers: ${user.followers ?? 0}`,
    user.created_at ? `Account since: ${user.created_at.slice(0, 4)}` : null,
  ];
  const own = repos.filter((r) => !r.fork).slice(0, 6);
  if (own.length) {
    lines.push("Recent own repositories:");
    for (const r of own) {
      const topics = r.topics?.length ? ` [${r.topics.slice(0, 5).join(", ")}]` : "";
      lines.push(
        `- ${r.name}${r.language ? ` (${r.language})` : ""}: ${r.description ?? "no description"}${topics}`,
      );
    }
  }
  return lines.filter(Boolean).join("\n");
}

/** Verifiable link to the email domain: public email or website on that domain (not free-text company/bio). */
function verifiedDomain(user: GithubUser, domain: string | null): boolean {
  if (!domain) return false;
  const email = user.email?.toLowerCase().split("@")[1];
  if (email && (email === domain || email.endsWith(`.${domain}`))) return true;
  try {
    const raw = user.blog?.trim();
    if (!raw) return false;
    const host = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`).hostname.toLowerCase();
    return host === domain || host.endsWith(`.${domain}`);
  } catch {
    return false;
  }
}

function pointsAtDomain(user: GithubUser, domain: string | null): boolean {
  if (!domain) return false;
  const brand = domain.split(".").slice(-2)[0] ?? domain;
  const hay = normalizeText(
    [user.blog, user.company, user.email].filter(Boolean).join(" "),
  );
  return hay.includes(domain) || (brand.length >= 4 && hay.includes(brand));
}

export async function lookupGithubProfile(input: {
  leadName: string;
  leadEmail: string;
  timeoutMs: number;
}): Promise<ScrapedDoc | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1000, input.timeoutMs));
  const signal = controller.signal;
  const domain = emailDomain(input.leadEmail);
  const wantName = normalizeText(input.leadName);
  try {
    let matchedByEmail = false;
    let logins: string[] = [];
    const byEmail = await getJson<{ items?: Array<{ login: string }> }>(
      githubUserSearchUrl(`${input.leadEmail.trim()} in:email`),
      signal,
    );
    if (byEmail.items?.length === 1) {
      logins = [byEmail.items[0]!.login];
      matchedByEmail = true;
    } else {
      const byName = await getJson<{ items?: Array<{ login: string }> }>(
        githubUserSearchUrl(`fullname:"${input.leadName.trim()}"`),
        signal,
      );
      logins = (byName.items ?? []).slice(0, 3).map((i) => i.login);
    }
    if (!logins.length) return null;

    const users = await Promise.all(
      logins.map((login) =>
        getJson<GithubUser>(`${GITHUB_API}/users/${encodeURIComponent(login)}`, signal),
      ),
    );
    const candidates = matchedByEmail
      ? users
      : users.filter((u) => normalizeText(u.name ?? "") === wantName);
    if (!candidates.length) return null;
    const user =
      candidates.find((u) => pointsAtDomain(u, domain)) ??
      (candidates.length === 1 ? candidates[0]! : null);
    if (!user) return null;

    const repos = await getJson<GithubRepo[]>(
      `${GITHUB_API}/users/${encodeURIComponent(user.login)}/repos?sort=updated&per_page=8`,
      signal,
    ).catch(() => [] as GithubRepo[]);

    const firstParty = matchedByEmail || verifiedDomain(user, domain);
    return {
      id: "",
      kind: "github",
      url: user.html_url,
      label: firstParty
        ? "GitHub profile (matched by public email / email domain)"
        : "GitHub profile (exact-name match only — namesake risk)",
      firstParty,
      text: profileText(user, repos),
      fetchedAt: new Date().toISOString(),
    };
  } catch (err) {
    if (signal.aborted) throw new Error("GitHub lookup timed out");
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
