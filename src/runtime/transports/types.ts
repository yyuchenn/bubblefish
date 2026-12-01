import type {
  Envelope,
  Reply,
  ProjectDocument,
  Command,
  HistoryPage,
  HistoryQuery,
  RichText,
} from '../../generated/core';

export type ProjectFormat = 'bf' | 'labelplus';
export interface ImportResult {
  document: ProjectDocument;
  warnings: string[];
  forceSaveAs: boolean;
}
export interface ImageProbe {
  width: number;
  height: number;
  checksum: string;
  format: string;
}
export interface CoreTransport {
  ready(): Promise<void>;
  dispatch(envelope: Envelope): Promise<Reply>;
  acknowledge(sessionId: string, commandId: string): Promise<void>;
  importProject(bytes: Uint8Array, format: ProjectFormat, projectId: string): Promise<ImportResult>;
  exportProject(projectId: string, format: ProjectFormat): Promise<Uint8Array>;
  probeImage(bytes: Uint8Array): Promise<ImageProbe>;
  inspectTranslation?(snippet: string): Promise<RichText>;
  history?(projectId: string, query?: HistoryQuery): Promise<HistoryPage>;
  preview?(
    projectId: string,
    commands: Command[],
    expectedStateId?: string,
  ): Promise<ProjectDocument>;
  encodeProject?(document: ProjectDocument, format: ProjectFormat): Promise<Uint8Array>;
  dispose(): void;
}
