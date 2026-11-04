grammar Expression;

// `>`, `<` and `=` are senses only so that each reaches the parser and is refused with its
// own message from messages.json; a parsed constraint never holds one.
constraint : expression sense expression EOF ;

expression : term ((PLUS | MINUS) term)* ;

term : MINUS? (NUMBER (STAR quantity)? | quantity) ;

quantity : SUM LPAR reference RPAR ;

reference : name filters? DOT name ;

filters : LSQB filter (COMMA filter)* RSQB ;

// Each choice is made on one token, here and in `term`: ANTLR reports a choice that no
// alternative takes at the choice's start, so a later token would be refused there.
filter : name (ASSIGN value | IN LPAR value (COMMA value)* RPAR) ;

name : WORD | SUM | IN ;

value : STRING | WORD | NUMBER | SUM | IN ;

sense : EQ | LE | GE | GT | LT | ASSIGN ;

// A keyword comes before WORD: on a tie in length the first rule wins.
SUM : 'sum' ;
IN : 'in' ;
EQ : '==' ;
LE : '<=' ;
GE : '>=' ;
GT : '>' ;
LT : '<' ;
ASSIGN : '=' ;
PLUS : '+' ;
MINUS : '-' ;
STAR : '*' ;
LPAR : '(' ;
RPAR : ')' ;
LSQB : '[' ;
RSQB : ']' ;
COMMA : ',' ;
DOT : '.' ;
NUMBER : (DIGIT+ '.'? DIGIT* | '.' DIGIT+) ([eE] [+-]? DIGIT+)? ;
WORD : [A-Za-z_] [A-Za-z0-9_]* ;
STRING : '"' (~["\\] | '\\' .)* '"' | '\'' (~['\\] | '\\' .)* '\'' ;
// A quote never closed. It is refused at the quote, and lets an editor complete a value
// inside it. Whenever the quote is closed, STRING is the longer match.
OPEN_STRING : '"' (~["\\] | '\\' .)* | '\'' (~['\\] | '\\' .)* ;
WS : [ \t\r\n\f\u000B]+ -> skip ;
// Without this, ANTLR's lexer drops a character no rule matches and the parse goes on.
UNREADABLE : . ;

fragment DIGIT : [0-9] ;
