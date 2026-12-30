import type { PublicConnection } from "@/server/connections";
export type { ColumnInfo, ForeignKey, Structure, ObjectInfo, QueryResult, SchemaGraph, ResultColumn, Filter, TestResult } from "@/server/adapters/types";
export type Conn = Omit<PublicConnection, "lastCheckedAt" | "createdAt" | "credentialsRotatedAt"> & {
  lastCheckedAt: string | null;
  createdAt: string;
  credentialsRotatedAt: string;
};
export type Role = "admin" | "editor" | "viewer";
export interface Workspace {
  id: string;
  name: string;
  role: Role;
  ownerId: string;
}
