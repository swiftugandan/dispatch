export interface DispatchRuntimeConfig {
  authMode: 'local_owner' | 'local_password';
  llmProvider: 'local_openai' | 'gemini';
  sandboxRuntime: 'unkernel' | 'node';
  offlineMode: boolean;
  defaultChiefModel: string;
  defaultWorkerModel: string;
  defaultModel: string;
  repoUrl?: string;
}

declare global {
  interface Window {
    __DISPATCH_RUNTIME_CONFIG__?: Partial<DispatchRuntimeConfig>;
  }
}

const DEFAULT_RUNTIME_CONFIG: DispatchRuntimeConfig = {
  authMode: 'local_owner',
  llmProvider: 'local_openai',
  sandboxRuntime: 'unkernel',
  offlineMode: true,
  defaultChiefModel: 'qwen2.5-coder:14b',
  defaultWorkerModel: 'qwen2.5-coder:14b',
  defaultModel: 'qwen2.5-coder:14b',
};

export function getRuntimeConfig(): DispatchRuntimeConfig {
  if (typeof window === 'undefined' || !window.__DISPATCH_RUNTIME_CONFIG__) {
    return DEFAULT_RUNTIME_CONFIG;
  }
  const raw = window.__DISPATCH_RUNTIME_CONFIG__;
  const chiefModel =
    typeof raw.defaultChiefModel === 'string' && raw.defaultChiefModel.trim()
      ? raw.defaultChiefModel.trim()
      : typeof raw.defaultModel === 'string' && raw.defaultModel.trim()
        ? raw.defaultModel.trim()
        : DEFAULT_RUNTIME_CONFIG.defaultChiefModel;
  const workerModel =
    typeof raw.defaultWorkerModel === 'string' && raw.defaultWorkerModel.trim()
      ? raw.defaultWorkerModel.trim()
      : chiefModel;
  return {
    authMode: raw.authMode === 'local_password' ? 'local_password' : 'local_owner',
    llmProvider: raw.llmProvider === 'gemini' ? 'gemini' : 'local_openai',
    sandboxRuntime: raw.sandboxRuntime === 'node' ? 'node' : 'unkernel',
    offlineMode: typeof raw.offlineMode === 'boolean' ? raw.offlineMode : true,
    defaultChiefModel: chiefModel,
    defaultWorkerModel: workerModel,
    defaultModel: chiefModel,
    repoUrl: typeof raw.repoUrl === 'string' ? raw.repoUrl : undefined,
  };
}
