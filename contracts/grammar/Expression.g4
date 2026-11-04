grammar Expression;

// `>`, `<` and `=` are senses only so that each reaches the parser and is refused with its
// own message from messages.json; a parsed constraint never holds one.
constraint : expression sense expression EOF ;

expression : term ((PLUS | MINUS) term)* ;

term : factor ((STAR | SLASH) factor)* ;

// Each choice is made on one token, here and below: ANTLR reports a choice that no
// alternative takes at the choice's start, so a later token would be refused there. A
// call and a reference both start with a name, so the token after it chooses.
factor : MINUS factor | NUMBER | LPAR expression RPAR | name (arguments | reference) ;

arguments : LPAR (argument (COMMA argument)*)? RPAR ;

argument : OVER ASSIGN name | expression ;

// With no attribute, a reference is a selection, which only a measure takes.
reference : selection? (DOT name (DOT name)?)? ;

selection : LSQB (names | filter (COMMA filter)*) RSQB ;

names : STRING (COMMA STRING)* ;

filter : name (DOT name)? (
      ASSIGN value
    | NE value
    | (LT | LE | GT | GE) number
    | IN values
    | NOT IN values
    | LIKE value
    ) ;

values : LPAR value (COMMA value)* RPAR ;

number : MINUS? NUMBER ;

name : WORD | IN | NOT | LIKE ;

value : STRING | WORD | NUMBER | IN | NOT | LIKE ;

sense : EQ | LE | GE | GT | LT | ASSIGN ;

// A keyword comes before WORD: on a tie in length the first rule wins.
IN : 'in' ;
NOT : 'not' ;
LIKE : 'like' ;
OVER : 'over' ;
EQ : '==' ;
NE : '!=' ;
LE : '<=' ;
GE : '>=' ;
GT : '>' ;
LT : '<' ;
ASSIGN : '=' ;
PLUS : '+' ;
MINUS : '-' ;
STAR : '*' ;
SLASH : '/' ;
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
