export const chatStorageEndpoint = '/api/v1/chat-storage';
export const chatStorageElementId = 'crossnode-chat-storage';
export const chatSendPrefix = 'send:';

export const durableChatSendMethods = new Set<string>([
  'conversations.send',
  'conversations.resend',
  'conversations.interject',
  'conversations.calls.send',
  'conversations.compact',
]);

export const chatDraftKeyPattern = /^crossnode\.chat-(?:text|attachments|doc)\.v1\.[a-zA-Z0-9_-]{1,100}\.[a-zA-Z0-9%_.'!()~*:-]{1,512}$/;
export const chatSendKeyPattern = /^send:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
