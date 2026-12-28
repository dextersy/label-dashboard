import axios from 'axios';

/** True when the API knows how to reach ai-chat-service. */
export function isAiServiceConfigured(): boolean {
  return !!(process.env.AI_SERVICE_URL && process.env.AI_SERVICE_SECRET);
}

/** Generates text with ai-chat-service (Claude), which runs on the same server as the API. */
export async function generateAiText(prompt: string): Promise<string> {
  try {
    const response = await axios.post(
      `${process.env.AI_SERVICE_URL}/generate`,
      { prompt },
      {
        headers: { 'X-AI-Service-Secret': process.env.AI_SERVICE_SECRET },
        timeout: 100 * 1000, // a little longer than the service's own 90s limit
        proxy: false,
      }
    );
    return response.data.text;
  } catch (error: any) {
    // Don't rethrow the axios error: logging it would print the secret header
    throw new Error(`AI service request failed: ${error.response?.data?.error || error.message}`);
  }
}
