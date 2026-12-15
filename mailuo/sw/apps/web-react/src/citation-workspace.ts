import {parseCitations, parseSourceVersions, sourceVersionMap, type CitationEntity, type CitationLocator, type SourceVersionEntity} from '../../../packages/citation-engine/src/index.js';
import type {GraphSnapshot} from '../../../packages/core-model/src/index.js';
import {readExchange,type Workspace} from './workspace.js';

export type CitationEdit =
  | {type: 'source.version.upsert'; value: SourceVersionEntity}
  | {type: 'citation.set'; value: CitationEntity}
  | {type: 'citation.reverify'; id: string; expectedVersionId: string; expectedLocator: CitationLocator; locator: CitationLocator};

export function readWorkspaceCitations(exchange: Workspace['exchangeState'] | undefined, graph: GraphSnapshot) {
  if (!exchange) return undefined;
  try {
    const document=readExchange(exchange);
    const versions = parseSourceVersions(document.sourceVersions ?? []);
    const citations = parseCitations(document.citations ?? []);
    return {evidence: {
      sources: graph.sources,
      sourceVersions: sourceVersionMap(versions),
      citations: new Map(citations.map(citation => [citation.id, citation])),
    }};
  } catch (error) {
    return {error: error instanceof Error ? error.message : String(error)};
  }
}
