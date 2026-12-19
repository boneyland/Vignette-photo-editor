// The name the page shows for the AI that answers: Claude inside Claude or with an Anthropic key, otherwise the provider
// the person picked under More > AI provider and key. User-facing text reads it through AI() when it is shown, never
// copies it at load.
export const ai = { name: 'Claude' };
export const AI = () => ai.name;
