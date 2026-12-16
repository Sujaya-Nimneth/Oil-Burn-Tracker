import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  validateSubmission,
  sanitizeMarkdown,
  buildIssuePayload,
  corsHeaders,
  onRequestOptions,
  onRequestPost,
  resetRateLimitsForTest
} from './submit';

describe('validateSubmission', () => {
  it('accepts a valid submission with recordId and datasetVersion', () => {
    const res = validateSubmission({
      recordId: 'gaza:a1b2c3d4e5f6',
      datasetVersion: 'v2-2026-12-15-deadbeef',
      humanity: '  A teacher who kept notebooks for every student  ',
      relationship: 'family',
      age: 34,
      region: 'Gaza',
      photoUrl: 'https://example.com/photo.jpg'
    });
    expect(res).toEqual({
      ok: true,
      data: {
        recordId: 'gaza:a1b2c3d4e5f6',
        datasetVersion: 'v2-2026-12-15-deadbeef',
        entryNumber: null,
        humanity: 'A teacher who kept notebooks for every student',
        relationship: 'family',
        age: 34,
        region: 'Gaza',
        photoUrl: 'https://example.com/photo.jpg'
      }
    });
  });

  it('rejects malformed recordId or datasetVersion', () => {
    expect(
      validateSubmission({
        recordId: 'gaza:not-hex!!',
        humanity: 'A baker who opened before dawn every morning',
        relationship: 'friend',
        region: 'Gaza'
      }).ok
    ).toBe(false);

    expect(
      validateSubmission({
        datasetVersion: 'bad version with spaces\n#injected',
        humanity: 'A baker who opened before dawn every morning',
        relationship: 'friend',
        region: 'Gaza'
      }).ok
    ).toBe(false);
  });

  it('rejects whitespace-only humanity strings', () => {
    expect(
      validateSubmission({
        humanity: '               ',
        relationship: 'friend',
        region: 'Lebanon'
      }).ok
    ).toBe(false);
  });

  it('enforces allowlists on relationship and region', () => {
    expect(
      validateSubmission({
        humanity: 'A baker who opened before dawn every morning',
        relationship: 'arbitrary-value',
        region: 'Gaza'
      }).ok
    ).toBe(false);
    expect(
      validateSubmission({
        humanity: 'A baker who opened before dawn every morning',
        relationship: 'friend',
        region: 'Mars'
      }).ok
    ).toBe(false);
  });

  it('rejects out-of-range age and non-http photo URLs', () => {
    expect(
      validateSubmission({
        humanity: 'A baker who opened before dawn every morning',
        relationship: 'friend',
        region: 'Israel',
        age: -5
      }).ok
    ).toBe(false);
    expect(
      validateSubmission({
        humanity: 'A baker who opened before dawn every morning',
        relationship: 'friend',
        region: 'Israel',
        photoUrl: 'javascript:alert(1)'
      }).ok
    ).toBe(false);
  });
});

describe('sanitizeMarkdown & buildIssuePayload', () => {
  it('neutralizes GitHub @mentions and Markdown control characters', () => {
    const safe = sanitizeMarkdown(
      'Hello @octocat\n# Heading [link](https://evil.test)'
    );
    expect(safe).not.toContain('@octocat');
    expect(safe).not.toContain('\n');
    expect(safe).toContain('(at)octocat');
  });

  it('embeds recordId and datasetVersion in the issue payload when provided', () => {
    const payload = buildIssuePayload(
      {
        recordId: 'gaza:0123456789ab',
        datasetVersion: 'v2-2026-12-15-abcdef01',
        entryNumber: null,
        humanity: 'A nurse who worked double shifts at the clinic',
        relationship: 'colleague',
        age: 29,
        region: 'Gaza',
        photoUrl: null
      },
      '2026-11-21T00:00:00.000Z'
    );
    expect(payload.title).toContain('[gaza:0123456789ab]');
    expect(payload.body).toContain('**Record ID:** `gaza:0123456789ab`');
    expect(payload.body).toContain(
      '**Dataset version:** `v2-2026-12-15-abcdef01`'
    );
  });

  it('leaves legacy entryNumber-only submissions explicitly unassigned', () => {
    const payload = buildIssuePayload(
      {
        recordId: null,
        datasetVersion: null,
        entryNumber: 7,
        humanity: 'A nurse who worked double shifts at the clinic',
        relationship: 'colleague',
        age: 29,
        region: 'Gaza',
        photoUrl: null
      },
      '2026-11-21T00:00:00.000Z'
    );
    expect(payload.body).not.toContain('Submitted by:');
    expect(payload.title).toContain('(unassigned)');
    expect(payload.body).toContain(
      'Historical list position (legacy, unassigned): #7'
    );
  });
});

describe('corsHeaders & onRequestPost', () => {
  beforeEach(() => {
    resetRateLimitsForTest();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('restricts CORS origin instead of returning wildcard *', () => {
    expect(
      corsHeaders('https://evil.example')['Access-Control-Allow-Origin']
    ).toBe('https://monitor-the-war.pages.dev');
    expect(
      corsHeaders('http://localhost:3000')['Access-Control-Allow-Origin']
    ).toBe('http://localhost:3000');
  });

  it('ignores legacy contactEmail field and sends exact record reference in mocked GitHub issue', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          number: 99,
          html_url: 'https://github.com/test/99'
        }),
        { status: 201 }
      )
    );

    const res = await onRequestPost({
      request: new Request(
        'https://monitor-the-war.pages.dev/api/memorial/submit',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://monitor-the-war.pages.dev',
            'CF-Connecting-IP': '198.51.100.10'
          },
          body: JSON.stringify({
            recordId: 'gaza:fedcba987654',
            datasetVersion: 'v2-2026-12-15-11223344',
            humanity: 'A doctor who stayed with his patients through the night',
            relationship: 'colleague',
            region: 'Gaza',
            contactEmail: 'private@example.com'
          })
        }
      ),
      env: { GITHUB_TOKEN: 'ghp_test' }
    } as Parameters<typeof onRequestPost>[0]);

    expect(res.status).toBe(201);
    const sentBody = JSON.parse(
      String(fetchMock.mock.calls[0]?.[1]?.body ?? '{}')
    ) as { title?: string; body?: string };
    expect(JSON.stringify(sentBody)).not.toContain('private@example.com');
    expect(sentBody.title).toContain('[gaza:fedcba987654]');
    expect(sentBody.body).toContain('`gaza:fedcba987654`');
    expect(sentBody.body).toContain('`v2-2026-12-15-11223344`');
  });
});

it('answers browser preflight with POST permission and a restricted origin', async () => {
  const request = new Request('https://example.org/api/memorial/submit', {
    method: 'OPTIONS',
    headers: { Origin: 'https://untrusted.invalid' }
  });
  const response = await onRequestOptions({ request } as Parameters<
    typeof onRequestOptions
  >[0]);
  expect(response.status).toBe(204);
  expect(response.headers.get('Access-Control-Allow-Origin')).toBe(
    corsHeaders()['Access-Control-Allow-Origin']
  );
  expect(response.headers.get('Access-Control-Allow-Methods')).toContain(
    'POST'
  );
  expect(response.headers.get('Access-Control-Allow-Headers')).toContain(
    'Content-Type'
  );
});
