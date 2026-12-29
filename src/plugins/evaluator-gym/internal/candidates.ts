// Copyright 2026 Huawei Technologies Co., Ltd.
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import { string } from '../../../shared/json.js';
import { buildCandidateArchive } from './candidate-archive.js';
import { GymHttpClient, type GymHttpClientOptions } from './http.js';

export interface GymCandidateUpload {
  candidateStoreRef: string;
  candidateDigest: string;
  files: readonly string[];
  reused: boolean;
}

export class GymCandidateClient {
  private readonly http: GymHttpClient;

  constructor(options: GymHttpClientOptions) {
    this.http = new GymHttpClient({
      ...options,
      requestTimeoutMs: options.requestTimeoutMs ?? 120_000,
    });
  }

  async upload(
    directory: string,
    candidateDigest: string,
    signal: AbortSignal,
  ): Promise<GymCandidateUpload> {
    signal.throwIfAborted();
    const archive = await buildCandidateArchive(
      directory,
      candidateDigest,
      signal,
    );
    const raw = await this.http.postBinary(
      '/candidates',
      archive,
      'application/zip',
      signal,
    );
    const uploadedDigest = string(
      raw.candidate_digest,
      'candidate upload.candidate_digest',
    );
    if (uploadedDigest !== candidateDigest)
      throw new Error(
        `Gym stored candidate digest ${uploadedDigest}, expected ${candidateDigest}`,
      );
    return {
      candidateStoreRef: string(
        raw.candidate_store_ref,
        'candidate upload.candidate_store_ref',
      ),
      candidateDigest: uploadedDigest,
      files: Array.isArray(raw.files)
        ? raw.files.map((value) => String(value))
        : [],
      reused: raw.reused === true,
    };
  }
}
