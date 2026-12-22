// Cheerio 1.x and its selector engine use the node predicates that domutils
// previously re-exported. Keep their domhandler version for those predicates.
export * from 'domutils-current';
export { isTag, isCDATA, isText, isComment, isDocument, hasChildren } from 'domhandler';
