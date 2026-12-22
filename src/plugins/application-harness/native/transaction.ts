export type Change = {
  id: string;
  path: string;
  field?: string[];
  switch?: 'enable' | 'disable';
  command?: boolean;
  archive?: boolean;
  registry?: boolean;
  before: string | null;
  after: string | null;
  restore?: string;
  splice?: {
    offset: number;
    remove: string;
    insert: string;
    parentAbsent: boolean;
  };
  newDocument?: boolean;
  cacheDigest?: string;
  serverIdentity?: { before: string; after: string };
  executable?: boolean;
  mode?: number;
};
