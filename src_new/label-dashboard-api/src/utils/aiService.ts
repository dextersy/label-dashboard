import axios from 'axios';

/** ai-chat-service, which only listens on this server */
export const getAiServiceUrl = (): string => process.env.AI_SERVICE_URL || 'http://127.0.0.1:4000';

/** ai-chat-service is already writing as much as it can at the same time */
export class AiServiceBusyError extends Error {}

/**
 * Generates text with ai-chat-service (Claude), which runs on the same server as the API.
 * It checks the user's login token itself, so pass on the Authorization header of the request.
 */
export async function generateAiText(prompt: string, authorization: string | undefined): Promise<string> {
  const serviceUrl = getAiServiceUrl();
  try {
    const response = await axios.post(
      `${serviceUrl}/generate`,
      { prompt },
      {
        headers: { Authorization: authorization },
        timeout: 130 * 1000, // a little longer than the service's own 120s limit
        proxy: false,
      }
    );
    return response.data.text;
  } catch (error: any) {
    if (error.response?.status === 503) throw new AiServiceBusyError('AI service is busy');
    // Don't rethrow the axios error: logging it would print the user's token
    throw new Error(`AI service request to ${serviceUrl} failed: ${error.response?.data?.error || error.message}`);
  }
}
