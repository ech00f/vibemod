export const API_VERSION = '0.1.0' as const;
export const TASK_STATUSES = [
  'draft', 'clarifying', 'queued', 'running', 'awaiting_acceptance',
  'accepted', 'completed', 'paused', 'blocked', 'failed', 'cancelled', 'archived',
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const TASK_ACTIONS = ['clarify', 'queue', 'pause', 'resume', 'cancel', 'archive'] as const;
export type TaskAction = (typeof TASK_ACTIONS)[number];
export interface Project { id: string; name: string; description: string; created_at: string; updated_at: string }
export interface TaskBudget { token_limit: number; wall_time_seconds: number; max_parallel_agents: number }
export const DEFAULT_TASK_BUDGET: Readonly<TaskBudget> = Object.freeze({ token_limit: 100_000, wall_time_seconds: 3_600, max_parallel_agents: 1 });
export interface Task {
  id: string; project_id: string; title: string; request: string; status: TaskStatus; version: number;
  acceptance_criteria: string[]; budget: TaskBudget; created_at: string; updated_at: string;
}
export interface Message { id: string; task_id: string; role: 'user' | 'system'; content: string; created_at: string }
export interface TaskEvent { id: number; task_id: string; kind: string; summary: string; created_at: string; payload: Record<string, unknown> }
export interface TaskDetail { task: Task; messages: Message[]; events: TaskEvent[]; intents: []; runs: []; reviews: [] }
export type DiagnosticStatus = 'ready' | 'missing' | 'unknown' | 'error';
export interface DiagnosticCheck { id: string; status: DiagnosticStatus; summary: string; details?: string[] }
export interface RuntimeDiagnostics {
  collected_at: string; execution_context: 'host' | 'container';
  system: { platform: string; arch: string; cpu_count: number; memory_total_bytes: number };
  checks: DiagnosticCheck[];
}
export interface ApiError { error: { code: string; message: string } }
export interface CreateProjectInput { name: string; description?: string }
export interface CreateTaskInput { project_id: string; title: string; request: string; acceptance_criteria?: string[]; budget?: Partial<TaskBudget> }
export interface PostMessageInput { content: string; expected_version: number }
export interface TaskActionInput { action: TaskAction; expected_version: number }
export interface ListOptions { limit?: number; cursor?: string }
export interface HealthResponse { status: 'ok'; version: typeof API_VERSION }
export interface SessionResponse { authenticated: true }
export interface ProjectsResponse { projects: Project[] }
export interface ProjectResponse { project: Project }
export interface TasksResponse { tasks: Task[] }
export interface TaskResponse { task: Task }
export interface MessageResponse { message: Message; task: Task }
export interface EventsResponse { events: TaskEvent[] }
export type TaskDetailResponse = TaskDetail;
export * from './validation.js';
export * from './manual-sessions.js';
export type {
  BridgeSource, BridgeKind, Json, BridgeContext, EvidenceNamespace, EvidenceAttribution,
  BridgeActor, BridgeEvent, StoredEvent,
} from './evidence.js';
