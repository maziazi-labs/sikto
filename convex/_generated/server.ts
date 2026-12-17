/* eslint-disable */
/**
 * Generated utilities for implementing server-side Convex query and mutation
 * functions.
 */

import {
  actionGeneric,
  httpActionGeneric,
  internalActionGeneric,
  internalMutationGeneric,
  internalQueryGeneric,
  mutationGeneric,
  queryGeneric,
  type ActionBuilder,
  type GenericActionCtx,
  type GenericMutationCtx,
  type GenericQueryCtx,
  type HttpActionBuilder,
  type MutationBuilder,
  type QueryBuilder,
} from "convex/server";
import type { DataModel } from "./dataModel.js";

export const query: QueryBuilder<DataModel, "public"> =
  queryGeneric as QueryBuilder<DataModel, "public">;
export const internalQuery = internalQueryGeneric;
export const mutation: MutationBuilder<DataModel, "public"> =
  mutationGeneric as MutationBuilder<DataModel, "public">;
export const internalMutation: MutationBuilder<DataModel, "internal"> =
  internalMutationGeneric as MutationBuilder<DataModel, "internal">;
export const action: ActionBuilder<DataModel, "public"> =
  actionGeneric as ActionBuilder<DataModel, "public">;
export const internalAction = internalActionGeneric;
export const httpAction: HttpActionBuilder = httpActionGeneric;

export type QueryCtx = GenericQueryCtx<DataModel>;
export type MutationCtx = GenericMutationCtx<DataModel>;
export type ActionCtx = GenericActionCtx<DataModel>;
