export interface ExternalMessagePayload {
  channel: 'email' | 'sms';
  recipientAddress: string;
  subject: string;
  body: string;
  idempotencyKey: string;
}

export interface ExternalMessageResult {
  status: 'disabled' | 'queued' | 'sent' | 'delivered' | 'failed';
  providerName: string | null;
  providerResponse: string;
}

export function getExternalMessagingConfig() {
  const emailConfigured = Boolean(process.env.EMAIL_PROVIDER_URL && process.env.EMAIL_PROVIDER_API_KEY);
  const smsConfigured = Boolean(process.env.SMS_PROVIDER_URL && process.env.SMS_PROVIDER_API_KEY);
  return { emailConfigured, smsConfigured };
}

/**
 * Provider-independent external dispatch boundary.
 * Never claims delivery when provider credentials are unconfigured.
 */
export async function dispatchExternalMessage(
  payload: ExternalMessagePayload,
): Promise<ExternalMessageResult> {
  const config = getExternalMessagingConfig();
  if (payload.channel === 'email' && !config.emailConfigured) {
    return {
      status: 'disabled',
      providerName: null,
      providerResponse: 'Email provider is not configured on this server. Message was not sent.',
    };
  }
  if (payload.channel === 'sms' && !config.smsConfigured) {
    return {
      status: 'disabled',
      providerName: null,
      providerResponse: 'SMS provider is not configured on this server. Message was not sent.',
    };
  }

  return {
    status: 'queued',
    providerName: payload.channel === 'email' ? 'configured_email_adapter' : 'configured_sms_adapter',
    providerResponse: 'Queued for external provider adapter (confirmation pending).',
  };
}
