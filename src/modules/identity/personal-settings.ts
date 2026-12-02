import type { Kysely } from 'kysely';
import type { PlatformDatabase } from '../../platform/database.js';

export const marketingChannels = ['email', 'sms', 'whatsapp', 'push'] as const;
export type MarketingChannel = typeof marketingChannels[number];

const noticeVersion = 'marketing-v1';

interface Profile {
  displayName: string | null;
  locale: string | null;
  timeZone: string | null;
}

export class PersonalSettingsError extends Error {}

function normaliseProfile(changes: Partial<Profile>) {
  const displayName = changes.displayName?.trim() ?? changes.displayName;
  if (displayName === '') throw new PersonalSettingsError('Display name must contain text or be null.');

  let locale = changes.locale;
  const timeZone = changes.timeZone;
  try {
    if (locale != null) locale = new Intl.Locale(locale).toString();
    if (timeZone != null) {
      if (!/^[A-Za-z][A-Za-z0-9_+/-]*$/.test(timeZone)) throw new RangeError('Invalid zone.');
      new Intl.DateTimeFormat('en', { timeZone });
    }
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    throw new PersonalSettingsError('Use a valid locale and IANA time zone.');
  }
  if (locale && locale.length > 128) throw new PersonalSettingsError('Locale is too long after normalization.');
  return { display_name: displayName, locale, time_zone: timeZone };
}

export function createPersonalSettings(db: Kysely<PlatformDatabase>) {
  const profileFields = ['display_name as displayName', 'locale', 'time_zone as timeZone'] as const;
  function profile(userId: string) {
    return db.selectFrom('identity_users').select(profileFields).where('id', '=', userId).executeTakeFirstOrThrow();
  }

  async function hasMarketingConsent(userId: string, channel: MarketingChannel) {
    const latest = await db.selectFrom('identity_marketing_consent')
      .select(['granted', 'notice_version'])
      .where('user_id', '=', userId).where('channel', '=', channel)
      .orderBy('id', 'desc').limit(1).executeTakeFirst();
    return latest?.granted === true && latest.notice_version === noticeVersion;
  }

  return {
    profile,
    async updateProfile(userId: string, changes: Partial<Profile>) {
      const update = normaliseProfile(changes);
      if (Object.values(update).every(value => value === undefined)) return profile(userId);
      return db.updateTable('identity_users').set(update).where('id', '=', userId)
        .returning(profileFields).executeTakeFirstOrThrow();
    },
    async privacy(userId: string) {
      const decisions = await db.selectFrom('identity_marketing_consent')
        .distinctOn('channel').select(['channel', 'granted', 'recorded_at'])
        .where('user_id', '=', userId).orderBy('channel').orderBy('id', 'desc').execute();
      return {
        noticeVersion,
        marketing: marketingChannels.map(channel => {
          const decision = decisions.find(row => row.channel === channel);
          return { channel, granted: decision?.granted ?? false, updatedAt: decision?.recorded_at.toISOString() ?? null };
        }),
      };
    },
    hasMarketingConsent,
    async submitMarketingWithConsent<T>(
      userId: string,
      channel: MarketingChannel,
      submit: (userId: string, channel: MarketingChannel) => Promise<T>,
    ) {
      if (!(await hasMarketingConsent(userId, channel))) return { status: 'denied' as const };
      return { status: 'submitted' as const, result: await submit(userId, channel) };
    },
    async setMarketingConsent(userId: string, clientId: string, channel: MarketingChannel, granted: boolean, acceptedVersion?: string) {
      if (granted && acceptedVersion !== noticeVersion) {
        throw new PersonalSettingsError('Confirm the current marketing notice before opting in.');
      }
      return db.transaction().execute(async tx => {
        await tx.selectFrom('identity_users').select('id').where('id', '=', userId).forUpdate().executeTakeFirstOrThrow();
        const prior = await tx.selectFrom('identity_marketing_consent').select(['granted', 'notice_version', 'recorded_at'])
          .where('user_id', '=', userId).where('channel', '=', channel).orderBy('id', 'desc').limit(1).executeTakeFirst();
        if (prior?.granted === granted && prior.notice_version === noticeVersion) {
          return { channel, granted, updatedAt: prior.recorded_at.toISOString() };
        }
        const current = await tx.insertInto('identity_marketing_consent').values({
          user_id: userId, client_id: clientId, channel, granted, notice_version: noticeVersion,
        }).returning('recorded_at').executeTakeFirstOrThrow();
        return { channel, granted, updatedAt: current.recorded_at.toISOString() };
      });
    },
  };
}
