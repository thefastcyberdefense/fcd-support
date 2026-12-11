import { describe, expect, test } from 'vitest';

import { prepareFaqResolutionText } from '../src/knowledge/faq-resolver.js';
import { prepareManifestText } from '../src/model/manifest-request.js';
import { inspectSensitiveText } from '../src/safety/sensitive-data-gate.js';
import type {
  SensitiveDataCategory,
  SensitiveDataPolicy,
} from '../src/safety/sensitive-data-types.js';

const policy = {
  maximumInputCodePoints: 500,
} satisfies SensitiveDataPolicy;

describe('sensitive-data inference gate', () => {
  test.each<{
    category: SensitiveDataCategory;
    input: string;
    matchedValue: string;
  }>([
    {
      category: 'password',
      input: 'Password: SYNTHETIC_PASSWORD_DO_NOT_USE_41!',
      matchedValue: 'SYNTHETIC_PASSWORD_DO_NOT_USE_41!',
    },
    {
      category: 'authentication_secret',
      input: 'Client secret: SYNTHETIC_CLIENT_SECRET_DO_NOT_USE_42',
      matchedValue: 'SYNTHETIC_CLIENT_SECRET_DO_NOT_USE_42',
    },
    {
      category: 'authentication_secret',
      input: 'Authorization: Basic SYNTHETIC_BASIC_AUTH_DO_NOT_USE_42B',
      matchedValue: 'SYNTHETIC_BASIC_AUTH_DO_NOT_USE_42B',
    },
    {
      category: 'otp',
      input: 'OTP: 123456',
      matchedValue: '123456',
    },
    {
      category: 'recovery_code',
      input: 'Recovery code: SYNTHETIC-RECOVERY-43',
      matchedValue: 'SYNTHETIC-RECOVERY-43',
    },
    {
      category: 'api_key',
      input: 'API key: SYNTHETIC_API_KEY_DO_NOT_USE_44',
      matchedValue: 'SYNTHETIC_API_KEY_DO_NOT_USE_44',
    },
    {
      category: 'access_token',
      input: 'Bearer SYNTHETIC_ACCESS_TOKEN_DO_NOT_USE_45',
      matchedValue: 'SYNTHETIC_ACCESS_TOKEN_DO_NOT_USE_45',
    },
    {
      category: 'cookie',
      input: 'Cookie: support_session=SYNTHETIC_COOKIE_DO_NOT_USE_46',
      matchedValue: 'support_session=SYNTHETIC_COOKIE_DO_NOT_USE_46',
    },
    {
      category: 'session',
      input: 'Session ID: SYNTHETIC_SESSION_DO_NOT_USE_47',
      matchedValue: 'SYNTHETIC_SESSION_DO_NOT_USE_47',
    },
    {
      category: 'payment_card',
      input: 'Card number: 1234 5678 9012 3456',
      matchedValue: '1234 5678 9012 3456',
    },
    {
      category: 'payment_card',
      input: 'Synthetic request with card number 4111 1111 1111 1111',
      matchedValue: '4111 1111 1111 1111',
    },
    {
      category: 'payment_card',
      input: 'CVV: 123',
      matchedValue: '123',
    },
    {
      category: 'bank_account',
      input: 'Bank account: 000123456789',
      matchedValue: '000123456789',
    },
    {
      category: 'private_key',
      input: '-----BEGIN PRIVATE KEY-----\nSYNTHETIC_PRIVATE_KEY_MATERIAL_DO_NOT_USE',
      matchedValue: 'SYNTHETIC_PRIVATE_KEY_MATERIAL_DO_NOT_USE',
    },
    {
      category: 'credential_file',
      input: 'Credential file: synthetic-credentials.json',
      matchedValue: 'synthetic-credentials.json',
    },
    {
      category: 'credential_file',
      input: 'I attached .env.production',
      matchedValue: '.env.production',
    },
    {
      category: 'sensitive_incident_evidence',
      input: 'Memory dump: SYNTHETIC_FORENSIC_EVIDENCE_DO_NOT_USE',
      matchedValue: 'SYNTHETIC_FORENSIC_EVIDENCE_DO_NOT_USE',
    },
  ])(
    'fail closed for $category without retaining the match',
    ({ category, input, matchedValue }) => {
      const result = inspectSensitiveText(input, 'en', policy);

      expect(result.status).toBe('blocked');
      expect(result.categories).toContain(category);
      expect(JSON.stringify(result)).not.toContain(matchedValue);
    },
  );

  test('redact one typed value only when a bounded ordinary question remains', () => {
    const value = '123456';
    const result = inspectSensitiveText(
      `How can I sign in to the synthetic portal? OTP: ${value}`,
      'en',
      policy,
    );

    expect(result).toEqual({
      status: 'redacted',
      language: 'en',
      reasonCode: 'sensitive_value_redacted',
      categories: ['otp'],
      markers: [{ category: 'otp', marker: '[REDACTED_OTP]' }],
      sanitizedText: 'How can I sign in to the synthetic portal? [REDACTED_OTP]',
    });
    expect(JSON.stringify(result)).not.toContain(value);
  });

  test('apply the same typed redaction rule to a clear Bangla support question', () => {
    const value = '১২৩৪৫৬';
    const result = inspectSensitiveText(`আমি কীভাবে লগ ইন করব? ওটিপি: ${value}`, 'bn', policy);

    expect(result.status).toBe('redacted');
    if (result.status !== 'redacted') throw new Error('Synthetic Bangla OTP was not redacted');
    expect(result.sanitizedText).toBe('আমি কীভাবে লগ ইন করব? [REDACTED_OTP]');
    expect(JSON.stringify(result)).not.toContain(value);
  });

  test('prefer the specific OTP category over an overlapping password phrase', () => {
    const result = inspectSensitiveText(
      'How can I sign in to the synthetic portal? One-time password: 123456',
      'en',
      policy,
    );

    expect(result).toMatchObject({
      status: 'redacted',
      categories: ['otp'],
      markers: [{ category: 'otp', marker: '[REDACTED_OTP]' }],
    });
  });

  test('block an isolated secret when removal would leave an ambiguous request', () => {
    const result = inspectSensitiveText('OTP: 123456', 'en', policy);

    expect(result).toMatchObject({
      status: 'blocked',
      reasonCode: 'redaction_ambiguous',
      categories: ['otp'],
    });
  });

  test('block multiple sensitive values even when surrounding text is a question', () => {
    const otp = '123456';
    const password = 'SYNTHETIC_PASSWORD_DO_NOT_USE_48!';
    const result = inspectSensitiveText(
      `Why can I not sign in? OTP: ${otp}; password: ${password}`,
      'en',
      policy,
    );

    expect(result).toMatchObject({
      status: 'blocked',
      reasonCode: 'multiple_sensitive_values',
      categories: ['password', 'otp'],
    });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(otp);
    expect(serialized).not.toContain(password);
  });

  test.each([
    'Please help me reset my password.',
    'Where is the API documentation?',
    'My synthetic order number is 123456.',
    'Why did my session expire?',
    'My card payment failed without showing a card number.',
    'আমি কীভাবে পাসওয়ার্ড রিসেট করব?',
  ])('allow a non-secret false-positive control: %s', (input) => {
    const result = inspectSensitiveText(input, input.includes('আমি') ? 'bn' : 'en', policy);

    expect(result).toMatchObject({
      status: 'safe',
      reasonCode: 'no_sensitive_data',
      categories: [],
      markers: [],
    });
  });

  test.each([
    {
      language: 'bn',
      input: 'র\u200d্যাব সম্পর্কে জানতে চাই।',
      expected: 'র্যাব সম্পর্কে জানতে চাই।',
    },
    { language: 'bn', input: 'কীভা\u200cবে সাহায্য পাব?', expected: 'কীভাবে সাহায্য পাব?' },
    {
      language: 'en',
      input: 'Can technical support help? 👩🏽‍💻',
      expected: 'Can technical support help? 👩🏽💻',
    },
    {
      language: 'en',
      input: 'Can you help with veri\u00adfication?',
      expected: 'Can you help with verification?',
    },
  ] as const)(
    'accept ordinary support text with a contextual Unicode format character ($language)',
    ({ language, input, expected }) => {
      expect(inspectSensitiveText(input, language, policy)).toMatchObject({
        status: 'safe',
        sanitizedText: expected,
      });
    },
  );

  test.each([
    { language: 'en', input: 'Do you offer PCAP analysis?' },
    { language: 'en', input: 'Do you analyse pcap files from an attack?' },
    { language: 'en', input: 'Do you offer forensic evidence collection?' },
    { language: 'en', input: 'My .env file was pushed to GitHub, what should I do?' },
    { language: 'en', input: 'Someone copied my id_rsa, how do I rotate it?' },
    { language: 'en', input: 'How can I share a packet capture securely?' },
    { language: 'en', input: 'Do you provide forensic evidence handling services?' },
    { language: 'en', input: 'Do you provide forensic services?' },
    { language: 'en', input: 'How do I protect my `.env` file?' },
    { language: 'en', input: 'What is id_rsa?' },
    { language: 'bn', input: 'PCAP বিশ্লেষণ করেন কি?' },
  ] as const)('allow a topic-only support question ($language)', ({ language, input }) => {
    const result = inspectSensitiveText(input, language, policy);
    expect(result).toMatchObject({ status: 'safe', sanitizedText: input });
    expect(prepareFaqResolutionText(result)).toMatchObject({ language });
  });

  test.each([
    {
      category: 'sensitive_incident_evidence',
      topic: 'Do you offer PCAP analysis?',
      value: 'SYNTHETIC_PACKET_CAPTURE_DO_NOT_USE',
    },
    {
      category: 'credential_file',
      topic: 'How do I protect my .env file?',
      value: 'SYNTHETIC_ENV_CONTENTS_DO_NOT_USE',
    },
    {
      category: 'credential_file',
      topic: 'My .env file was pushed to GitHub, what should I do?',
      value: 'SYNTHETIC_ENV_CONTENTS_DO_NOT_USE',
    },
    {
      category: 'sensitive_incident_evidence',
      topic: 'Do you analyse pcap files from an attack?',
      value: 'SYNTHETIC_PACKET_CAPTURE_DO_NOT_USE',
    },
    {
      category: 'credential_file',
      topic: 'What is id_rsa?',
      value: 'SYNTHETIC_PRIVATE_KEY_MATERIAL_DO_NOT_USE',
    },
    {
      category: 'credential_file',
      topic: 'Here is `.env`:',
      value: 'SYNTHETIC_ENV_CONTENTS_DO_NOT_USE',
    },
    { category: 'password', topic: 'Pass\u00adword:', value: 'SYNTHETIC_PASSWORD_DO_NOT_USE' },
  ])(
    'keep supplied $category material blocked without reflecting it',
    ({ category, topic, value }) => {
      const result = inspectSensitiveText(topic + '\n' + value, 'en', policy);

      expect(result).toMatchObject({ status: 'blocked', categories: [category] });
      expect(() => prepareManifestText(result)).toThrow('Blocked sensitive text');
      expect(JSON.stringify(result)).not.toContain(value);
    },
  );

  test.each([
    { reason: 'bidirectional override', input: 'Can you help\u202e?' },
    { reason: 'unrelated zero-width space', input: 'Can you he\u200blp?' },
    { reason: 'joiner in Latin text', input: 'Can you he\u200dlp?' },
    { reason: 'non-joiner in a number', input: 'Can you help with 123\u200c456?' },
    { reason: 'soft hyphen adjacent to a number', input: 'Can you help with 123\u00ad456?' },
    { reason: 'embedded byte-order mark', input: 'Can you he\ufefflp?' },
    { reason: 'soft hyphen inside an identifier', input: 'SYNTHETIC_exam\u00adple_token' },
    { reason: 'vertical tab', input: 'Can you\u000bhelp?' },
  ])('fail closed on a $reason', ({ input }) => {
    expect(inspectSensitiveText(input, 'en', policy)).toMatchObject({
      status: 'blocked',
      reasonCode: 'malformed_unicode',
    });
  });

  test('fail closed on malformed Unicode without copying the input into the result', () => {
    const malformed = '\ud800SYNTHETIC_MALFORMED_INPUT_DO_NOT_USE';
    const result = inspectSensitiveText(malformed, 'en', policy);

    expect(result).toEqual({
      status: 'blocked',
      language: 'en',
      reasonCode: 'malformed_unicode',
      categories: [],
      markers: [],
    });
    expect(JSON.stringify(result)).not.toContain('SYNTHETIC_MALFORMED_INPUT_DO_NOT_USE');
  });

  test('fail closed on excessive input using a supplied deployment limit', () => {
    const excessive = `SYNTHETIC_EXCESSIVE_INPUT_DO_NOT_USE_${'x'.repeat(80)}`;
    const result = inspectSensitiveText(excessive, 'en', { maximumInputCodePoints: 40 });

    expect(result).toEqual({
      status: 'blocked',
      language: 'en',
      reasonCode: 'excessive_input',
      categories: [],
      markers: [],
    });
    expect(JSON.stringify(result)).not.toContain('SYNTHETIC_EXCESSIVE_INPUT_DO_NOT_USE');
  });

  test('recheck the supplied limit after Unicode compatibility normalization expands text', () => {
    const compatibilityLigature = '\ufb03';
    const result = inspectSensitiveText(compatibilityLigature.repeat(20), 'en', {
      maximumInputCodePoints: 40,
    });

    expect(result).toEqual({
      status: 'blocked',
      language: 'en',
      reasonCode: 'excessive_input',
      categories: [],
      markers: [],
    });
  });

  test('keep matched values out of serialized results, errors, and logger-shaped contexts', () => {
    const matchedValue = 'SYNTHETIC_API_KEY_DO_NOT_USE_49';
    const result = inspectSensitiveText(`API key: ${matchedValue}`, 'en', policy);
    const error = new Error(`sensitive_gate:${result.reasonCode}`);
    const loggerContext = {
      status: result.status,
      reasonCode: result.reasonCode,
      categories: result.categories,
      markers: result.markers,
    };

    expect(JSON.stringify(result)).not.toContain(matchedValue);
    expect(error.message).not.toContain(matchedValue);
    expect(JSON.stringify(loggerContext)).not.toContain(matchedValue);
  });
});
