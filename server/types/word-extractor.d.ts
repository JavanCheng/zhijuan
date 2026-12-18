declare module 'word-extractor' {
  interface WordDocument {
    getBody(): string;
  }

  class WordExtractor {
    extract(source: string | Buffer): Promise<WordDocument>;
  }

  export = WordExtractor;
}
