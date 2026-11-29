import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from './env-config.ts';

const APP_SECRET = '0123456789abcdef0123456789abcdef';

describe('loadConfig', () => {
  it('applies defaults', () => {
    expect(loadConfig({ DATABASE_URL: 'postgres://u:p@db:5432/app', APP_SECRET })).toEqual({
      version: 'dev',
      instanceName: null,
      sourceUrl: 'https://github.com/newses-app/newses',
      databaseUrl: 'postgres://u:p@db:5432/app',
      http: { host: '0.0.0.0', port: 8080, trustProxy: false },
      logLevel: 'info',
      blobDir: '/data/blobs',
      blobBucket: null,
      webDir: null,
      downloadsDir: null,
      publicUrl: null,
      compatTrace: false,
      archiveEnabled: true,
      archiveAthena: null,
      feeds: { updateIntervalSeconds: 1800, purgeDays: 180, disableAfterFailures: 20 },
      ops: { retentionDays: 90, auditRetentionDays: 365, hostHourlyBudget: 200, alertEmail: null },
      mail: null,
      fetchAllowPrivateNetworks: false,
      push: { trustedHosts: [], distributorUrl: null, tokens: new Map() },
      plugins: { trustedHosts: [] },
      appSecret: APP_SECRET,
      bootstrapAdmin: null,
    });
  });

  it('names the instance, trimmed and at most 100 characters', () => {
    const base = { DATABASE_URL: 'postgres://db/app', APP_SECRET };
    expect(loadConfig({ ...base, INSTANCE_NAME: ' Home ' }).instanceName).toBe('Home');
    expect(() => loadConfig({ ...base, INSTANCE_NAME: 'x'.repeat(101) })).toThrow(ConfigError);
  });

  it("links the source: SOURCE_URL, else the repository at the build's tag or commit", () => {
    const base = { DATABASE_URL: 'postgres://db/app', APP_SECRET };
    expect(loadConfig({ ...base, NEWSES_VERSION: '1.2.3' }).sourceUrl).toBe(
      'https://github.com/newses-app/newses/tree/v1.2.3',
    );
    expect(loadConfig({ ...base, SOURCE_URL: 'https://git.example/fork' }).sourceUrl).toBe(
      'https://git.example/fork',
    );
    expect(() => loadConfig({ ...base, SOURCE_URL: 'ftp://git.example' })).toThrow(ConfigError);
  });

  it('trims the public URL and accepts only http(s)', () => {
    const base = { DATABASE_URL: 'postgres://db/app', APP_SECRET };
    expect(loadConfig({ ...base, PUBLIC_URL: 'https://reader.example/' }).publicUrl).toBe(
      'https://reader.example',
    );
    expect(() => loadConfig({ ...base, PUBLIC_URL: 'ftp://reader.example' })).toThrow(ConfigError);
  });

  it('turns on compatibility tracing only for true', () => {
    const base = { DATABASE_URL: 'postgres://db/app', APP_SECRET };
    expect(loadConfig({ ...base, COMPAT_TRACE: 'true' }).compatTrace).toBe(true);
    expect(() => loadConfig({ ...base, COMPAT_TRACE: 'yes' })).toThrow(ConfigError);
  });

  it('turns off the archive only for false', () => {
    const base = { DATABASE_URL: 'postgres://db/app', APP_SECRET };
    expect(loadConfig({ ...base, ARCHIVE_ENABLED: 'false' }).archiveEnabled).toBe(false);
    expect(() => loadConfig({ ...base, ARCHIVE_ENABLED: 'yes' })).toThrow(ConfigError);
    expect(
      loadConfig({ ...base, ARCHIVE_ATHENA_WORKGROUP: 'wg', ARCHIVE_ATHENA_DATABASE: 'db' })
        .archiveAthena,
    ).toEqual({ workgroup: 'wg', database: 'db' });
    expect(() => loadConfig({ ...base, ARCHIVE_ATHENA_WORKGROUP: 'wg' })).toThrow(ConfigError);
  });

  it('sends alert email only with an SMTP server', () => {
    const base = { DATABASE_URL: 'postgres://db/app', APP_SECRET };
    expect(
      loadConfig({ ...base, SMTP_URL: 'smtp://mail:25', ALERT_EMAIL_TO: 'ops@newses.invalid' }).ops
        .alertEmail,
    ).toEqual({
      smtpUrl: 'smtp://mail:25',
      to: 'ops@newses.invalid',
      from: 'Newses <newses@localhost>',
    });
    expect(loadConfig({ ...base, SMTP_URL: 'smtp://mail:25' }).ops.alertEmail).toBeNull();
    expect(() => loadConfig({ ...base, ALERT_EMAIL_TO: 'ops@newses.invalid' })).toThrow(
      ConfigError,
    );
    expect(() => loadConfig({ ...base, SMTP_URL: 'http://mail' })).toThrow(ConfigError);
  });

  it('emails users over SMTP or SES, from the public host unless MAIL_FROM is set', () => {
    const base = { DATABASE_URL: 'postgres://db/app', APP_SECRET };
    expect(loadConfig(base).mail).toBeNull();
    expect(loadConfig({ ...base, SMTP_URL: 'smtp://mail:25' }).mail).toEqual({
      from: 'Newses <newses@localhost>',
      transport: { kind: 'smtp', url: 'smtp://mail:25' },
    });
    expect(
      loadConfig({
        ...base,
        PUBLIC_URL: 'https://reader.newses.invalid/',
        MAIL_SES_CONFIGURATION_SET: 'newses-dev-mail',
      }).mail,
    ).toEqual({
      from: 'Newses <newses@reader.newses.invalid>',
      transport: { kind: 'ses', configurationSet: 'newses-dev-mail' },
    });
    const custom = loadConfig({
      ...base,
      SMTP_URL: 'smtp://mail:25',
      MAIL_FROM: 'Reader <reader@newses.invalid>',
      ALERT_EMAIL_TO: 'ops@newses.invalid',
    });
    expect(custom.mail?.from).toBe('Reader <reader@newses.invalid>');
    expect(custom.ops.alertEmail?.from).toBe('Reader <reader@newses.invalid>');
    expect(
      loadConfig({
        ...base,
        SMTP_URL: 'smtp://mail:25',
        ALERT_EMAIL_TO: 'ops@newses.invalid',
        ALERT_EMAIL_FROM: 'Alerts <ops@newses.invalid>',
      }).ops.alertEmail?.from,
    ).toBe('Alerts <ops@newses.invalid>');
    expect(() =>
      loadConfig({ ...base, SMTP_URL: 'smtp://mail:25', MAIL_SES_CONFIGURATION_SET: 'set' }),
    ).toThrow(ConfigError);
  });

  it('parses overrides', () => {
    const config = loadConfig({
      DATABASE_URL: 'postgresql://db/app',
      APP_SECRET,
      HOST: '127.0.0.1',
      PORT: '3000',
      LOG_LEVEL: 'debug',
      BLOB_DIR: '/tmp/blobs',
    });
    expect(config.http).toEqual({ host: '127.0.0.1', port: 3000, trustProxy: false });
    expect(config.logLevel).toBe('debug');
    expect(config.blobDir).toBe('/tmp/blobs');
  });

  it('parses proxy trust and admin bootstrap', () => {
    const base = { DATABASE_URL: 'postgres://db/app', APP_SECRET };
    expect(loadConfig({ ...base, TRUST_PROXY: 'true' }).http.trustProxy).toBe(true);
    expect(loadConfig({ ...base, TRUST_PROXY: '10.0.0.0/8' }).http.trustProxy).toBe('10.0.0.0/8');
    expect(loadConfig({ ...base, TRUST_PROXY: '2' }).http.trustProxy).toBe(2);
    expect(loadConfig({ ...base, BLOB_BUCKET: 'blobs' }).blobBucket).toBe('blobs');
    expect(
      loadConfig({ ...base, ADMIN_LOGIN: 'admin', ADMIN_PASSWORD: 'long enough' }).bootstrapAdmin,
    ).toEqual({ login: 'admin', password: 'long enough' });
    expect(() => loadConfig({ ...base, ADMIN_LOGIN: 'admin' })).toThrow(/set together/);
    expect(
      loadConfig({ ...base, FETCH_ALLOW_PRIVATE_NETWORKS: 'true' }).fetchAllowPrivateNetworks,
    ).toBe(true);
    expect(
      loadConfig({ ...base, FETCH_ALLOW_PRIVATE_NETWORKS: '192.168.1.0/24, 10.0.0.5' })
        .fetchAllowPrivateNetworks,
    ).toEqual(['192.168.1.0/24', '10.0.0.5']);
    expect(loadConfig({ ...base, ADMIN_LOGIN: '', ADMIN_PASSWORD: '' }).bootstrapAdmin).toBeNull();
  });

  it('parses the push distributor and the hosts trusted to be on private networks', () => {
    const base = { DATABASE_URL: 'postgres://db/app', APP_SECRET };
    expect(loadConfig(base).push).toEqual({
      trustedHosts: [],
      distributorUrl: null,
      tokens: new Map(),
    });
    expect(
      loadConfig({
        ...base,
        PUSH_TRUSTED_HOSTS: 'Ntfy.Newses.invalid, push.lan',
        PUSH_DISTRIBUTOR_URL: 'https://ntfy.newses.invalid/',
      }).push,
    ).toEqual({
      trustedHosts: ['ntfy.newses.invalid', 'push.lan'],
      distributorUrl: 'https://ntfy.newses.invalid',
      tokens: new Map(),
    });
    expect(() =>
      loadConfig({ ...base, PUSH_DISTRIBUTOR_URL: 'http://ntfy.newses.invalid' }),
    ).toThrow(/PUSH_DISTRIBUTOR_URL/);
  });

  it('parses the hosts plugins may reach on private networks, refusing ports', () => {
    const base = { DATABASE_URL: 'postgres://db/app', APP_SECRET };
    expect(loadConfig({ ...base, PLUGIN_TRUSTED_HOSTS: 'Ollama, llm.lan' }).plugins).toEqual({
      trustedHosts: ['ollama', 'llm.lan'],
    });
    expect(() => loadConfig({ ...base, PLUGIN_TRUSTED_HOSTS: 'ollama:11434' })).toThrow(
      /PLUGIN_TRUSTED_HOSTS/,
    );
  });

  it('parses the tokens the server publishes to push hosts with', () => {
    const base = { DATABASE_URL: 'postgres://db/app', APP_SECRET };
    expect(
      loadConfig({ ...base, PUSH_TOKENS: 'Ntfy.sh=tk_abc, ntfy.newses.invalid = tk_def,' }).push
        .tokens,
    ).toEqual(
      new Map([
        ['ntfy.sh', 'tk_abc'],
        ['ntfy.newses.invalid', 'tk_def'],
      ]),
    );
    for (const PUSH_TOKENS of ['tk_abc', 'ntfy.sh=', '=tk_abc', 'ntfy.sh=tk=abc', 'ntfy.sh=tk abc'])
      expect(() => loadConfig({ ...base, PUSH_TOKENS })).toThrow(/PUSH_TOKENS/);
    // The message names the variable, not its value.
    expect(() => loadConfig({ ...base, PUSH_TOKENS: 'ntfy.sh=tk=secret' })).not.toThrow(/secret/);
  });

  it('reports every invalid variable', () => {
    expect(() => loadConfig({ DATABASE_URL: 'mysql://db/app', PORT: 'abc' })).toThrow(ConfigError);
    expect(() => loadConfig({ PORT: '70000' })).toThrow(/DATABASE_URL[\s\S]*APP_SECRET[\s\S]*PORT/);
    expect(() => loadConfig({ DATABASE_URL: 'postgres://db/app', APP_SECRET: 'short' })).toThrow(
      /at least 32 characters/,
    );
  });
});
