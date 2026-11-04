// @ts-nocheck

import * as antlr from "antlr4ng";
import { Token } from "antlr4ng";


export class ExpressionLexer extends antlr.Lexer {
    public static readonly SUM = 1;
    public static readonly IN = 2;
    public static readonly EQ = 3;
    public static readonly LE = 4;
    public static readonly GE = 5;
    public static readonly GT = 6;
    public static readonly LT = 7;
    public static readonly ASSIGN = 8;
    public static readonly PLUS = 9;
    public static readonly MINUS = 10;
    public static readonly STAR = 11;
    public static readonly LPAR = 12;
    public static readonly RPAR = 13;
    public static readonly LSQB = 14;
    public static readonly RSQB = 15;
    public static readonly COMMA = 16;
    public static readonly DOT = 17;
    public static readonly NUMBER = 18;
    public static readonly WORD = 19;
    public static readonly STRING = 20;
    public static readonly OPEN_STRING = 21;
    public static readonly WS = 22;
    public static readonly UNREADABLE = 23;

    public static readonly channelNames = [
        "DEFAULT_TOKEN_CHANNEL", "HIDDEN"
    ];

    public static readonly literalNames = [
        null, "'sum'", "'in'", "'=='", "'<='", "'>='", "'>'", "'<'", "'='", 
        "'+'", "'-'", "'*'", "'('", "')'", "'['", "']'", "','", "'.'"
    ];

    public static readonly symbolicNames = [
        null, "SUM", "IN", "EQ", "LE", "GE", "GT", "LT", "ASSIGN", "PLUS", 
        "MINUS", "STAR", "LPAR", "RPAR", "LSQB", "RSQB", "COMMA", "DOT", 
        "NUMBER", "WORD", "STRING", "OPEN_STRING", "WS", "UNREADABLE"
    ];

    public static readonly modeNames = [
        "DEFAULT_MODE",
    ];

    public static readonly ruleNames = [
        "SUM", "IN", "EQ", "LE", "GE", "GT", "LT", "ASSIGN", "PLUS", "MINUS", 
        "STAR", "LPAR", "RPAR", "LSQB", "RSQB", "COMMA", "DOT", "NUMBER", 
        "WORD", "STRING", "OPEN_STRING", "WS", "UNREADABLE", "DIGIT",
    ];


    public constructor(input: antlr.CharStream) {
        super(input);
        this.interpreter = new antlr.LexerATNSimulator(this, ExpressionLexer._ATN, ExpressionLexer.decisionsToDFA, new antlr.PredictionContextCache());
    }

    public get grammarFileName(): string { return "Expression.g4"; }

    public get literalNames(): (string | null)[] { return ExpressionLexer.literalNames; }
    public get symbolicNames(): (string | null)[] { return ExpressionLexer.symbolicNames; }
    public get ruleNames(): string[] { return ExpressionLexer.ruleNames; }

    public get serializedATN(): number[] { return ExpressionLexer._serializedATN; }

    public get channelNames(): string[] { return ExpressionLexer.channelNames; }

    public get modeNames(): string[] { return ExpressionLexer.modeNames; }

    public static readonly _serializedATN: number[] = [
        4,0,23,182,6,-1,2,0,7,0,2,1,7,1,2,2,7,2,2,3,7,3,2,4,7,4,2,5,7,5,
        2,6,7,6,2,7,7,7,2,8,7,8,2,9,7,9,2,10,7,10,2,11,7,11,2,12,7,12,2,
        13,7,13,2,14,7,14,2,15,7,15,2,16,7,16,2,17,7,17,2,18,7,18,2,19,7,
        19,2,20,7,20,2,21,7,21,2,22,7,22,2,23,7,23,1,0,1,0,1,0,1,0,1,1,1,
        1,1,1,1,2,1,2,1,2,1,3,1,3,1,3,1,4,1,4,1,4,1,5,1,5,1,6,1,6,1,7,1,
        7,1,8,1,8,1,9,1,9,1,10,1,10,1,11,1,11,1,12,1,12,1,13,1,13,1,14,1,
        14,1,15,1,15,1,16,1,16,1,17,4,17,91,8,17,11,17,12,17,92,1,17,3,17,
        96,8,17,1,17,5,17,99,8,17,10,17,12,17,102,9,17,1,17,1,17,4,17,106,
        8,17,11,17,12,17,107,3,17,110,8,17,1,17,1,17,3,17,114,8,17,1,17,
        4,17,117,8,17,11,17,12,17,118,3,17,121,8,17,1,18,1,18,5,18,125,8,
        18,10,18,12,18,128,9,18,1,19,1,19,1,19,1,19,5,19,134,8,19,10,19,
        12,19,137,9,19,1,19,1,19,1,19,1,19,1,19,5,19,144,8,19,10,19,12,19,
        147,9,19,1,19,3,19,150,8,19,1,20,1,20,1,20,1,20,5,20,156,8,20,10,
        20,12,20,159,9,20,1,20,1,20,1,20,1,20,5,20,165,8,20,10,20,12,20,
        168,9,20,3,20,170,8,20,1,21,4,21,173,8,21,11,21,12,21,174,1,21,1,
        21,1,22,1,22,1,23,1,23,0,0,24,1,1,3,2,5,3,7,4,9,5,11,6,13,7,15,8,
        17,9,19,10,21,11,23,12,25,13,27,14,29,15,31,16,33,17,35,18,37,19,
        39,20,41,21,43,22,45,23,47,0,1,0,8,2,0,69,69,101,101,2,0,43,43,45,
        45,3,0,65,90,95,95,97,122,4,0,48,57,65,90,95,95,97,122,2,0,34,34,
        92,92,2,0,39,39,92,92,2,0,9,13,32,32,1,0,48,57,200,0,1,1,0,0,0,0,
        3,1,0,0,0,0,5,1,0,0,0,0,7,1,0,0,0,0,9,1,0,0,0,0,11,1,0,0,0,0,13,
        1,0,0,0,0,15,1,0,0,0,0,17,1,0,0,0,0,19,1,0,0,0,0,21,1,0,0,0,0,23,
        1,0,0,0,0,25,1,0,0,0,0,27,1,0,0,0,0,29,1,0,0,0,0,31,1,0,0,0,0,33,
        1,0,0,0,0,35,1,0,0,0,0,37,1,0,0,0,0,39,1,0,0,0,0,41,1,0,0,0,0,43,
        1,0,0,0,0,45,1,0,0,0,1,49,1,0,0,0,3,53,1,0,0,0,5,56,1,0,0,0,7,59,
        1,0,0,0,9,62,1,0,0,0,11,65,1,0,0,0,13,67,1,0,0,0,15,69,1,0,0,0,17,
        71,1,0,0,0,19,73,1,0,0,0,21,75,1,0,0,0,23,77,1,0,0,0,25,79,1,0,0,
        0,27,81,1,0,0,0,29,83,1,0,0,0,31,85,1,0,0,0,33,87,1,0,0,0,35,109,
        1,0,0,0,37,122,1,0,0,0,39,149,1,0,0,0,41,169,1,0,0,0,43,172,1,0,
        0,0,45,178,1,0,0,0,47,180,1,0,0,0,49,50,5,115,0,0,50,51,5,117,0,
        0,51,52,5,109,0,0,52,2,1,0,0,0,53,54,5,105,0,0,54,55,5,110,0,0,55,
        4,1,0,0,0,56,57,5,61,0,0,57,58,5,61,0,0,58,6,1,0,0,0,59,60,5,60,
        0,0,60,61,5,61,0,0,61,8,1,0,0,0,62,63,5,62,0,0,63,64,5,61,0,0,64,
        10,1,0,0,0,65,66,5,62,0,0,66,12,1,0,0,0,67,68,5,60,0,0,68,14,1,0,
        0,0,69,70,5,61,0,0,70,16,1,0,0,0,71,72,5,43,0,0,72,18,1,0,0,0,73,
        74,5,45,0,0,74,20,1,0,0,0,75,76,5,42,0,0,76,22,1,0,0,0,77,78,5,40,
        0,0,78,24,1,0,0,0,79,80,5,41,0,0,80,26,1,0,0,0,81,82,5,91,0,0,82,
        28,1,0,0,0,83,84,5,93,0,0,84,30,1,0,0,0,85,86,5,44,0,0,86,32,1,0,
        0,0,87,88,5,46,0,0,88,34,1,0,0,0,89,91,3,47,23,0,90,89,1,0,0,0,91,
        92,1,0,0,0,92,90,1,0,0,0,92,93,1,0,0,0,93,95,1,0,0,0,94,96,5,46,
        0,0,95,94,1,0,0,0,95,96,1,0,0,0,96,100,1,0,0,0,97,99,3,47,23,0,98,
        97,1,0,0,0,99,102,1,0,0,0,100,98,1,0,0,0,100,101,1,0,0,0,101,110,
        1,0,0,0,102,100,1,0,0,0,103,105,5,46,0,0,104,106,3,47,23,0,105,104,
        1,0,0,0,106,107,1,0,0,0,107,105,1,0,0,0,107,108,1,0,0,0,108,110,
        1,0,0,0,109,90,1,0,0,0,109,103,1,0,0,0,110,120,1,0,0,0,111,113,7,
        0,0,0,112,114,7,1,0,0,113,112,1,0,0,0,113,114,1,0,0,0,114,116,1,
        0,0,0,115,117,3,47,23,0,116,115,1,0,0,0,117,118,1,0,0,0,118,116,
        1,0,0,0,118,119,1,0,0,0,119,121,1,0,0,0,120,111,1,0,0,0,120,121,
        1,0,0,0,121,36,1,0,0,0,122,126,7,2,0,0,123,125,7,3,0,0,124,123,1,
        0,0,0,125,128,1,0,0,0,126,124,1,0,0,0,126,127,1,0,0,0,127,38,1,0,
        0,0,128,126,1,0,0,0,129,135,5,34,0,0,130,134,8,4,0,0,131,132,5,92,
        0,0,132,134,9,0,0,0,133,130,1,0,0,0,133,131,1,0,0,0,134,137,1,0,
        0,0,135,133,1,0,0,0,135,136,1,0,0,0,136,138,1,0,0,0,137,135,1,0,
        0,0,138,150,5,34,0,0,139,145,5,39,0,0,140,144,8,5,0,0,141,142,5,
        92,0,0,142,144,9,0,0,0,143,140,1,0,0,0,143,141,1,0,0,0,144,147,1,
        0,0,0,145,143,1,0,0,0,145,146,1,0,0,0,146,148,1,0,0,0,147,145,1,
        0,0,0,148,150,5,39,0,0,149,129,1,0,0,0,149,139,1,0,0,0,150,40,1,
        0,0,0,151,157,5,34,0,0,152,156,8,4,0,0,153,154,5,92,0,0,154,156,
        9,0,0,0,155,152,1,0,0,0,155,153,1,0,0,0,156,159,1,0,0,0,157,155,
        1,0,0,0,157,158,1,0,0,0,158,170,1,0,0,0,159,157,1,0,0,0,160,166,
        5,39,0,0,161,165,8,5,0,0,162,163,5,92,0,0,163,165,9,0,0,0,164,161,
        1,0,0,0,164,162,1,0,0,0,165,168,1,0,0,0,166,164,1,0,0,0,166,167,
        1,0,0,0,167,170,1,0,0,0,168,166,1,0,0,0,169,151,1,0,0,0,169,160,
        1,0,0,0,170,42,1,0,0,0,171,173,7,6,0,0,172,171,1,0,0,0,173,174,1,
        0,0,0,174,172,1,0,0,0,174,175,1,0,0,0,175,176,1,0,0,0,176,177,6,
        21,0,0,177,44,1,0,0,0,178,179,9,0,0,0,179,46,1,0,0,0,180,181,7,7,
        0,0,181,48,1,0,0,0,21,0,92,95,100,107,109,113,118,120,126,133,135,
        143,145,149,155,157,164,166,169,174,1,6,0,0
    ];

    private static __ATN: antlr.ATN;
    public static get _ATN(): antlr.ATN {
        if (!ExpressionLexer.__ATN) {
            ExpressionLexer.__ATN = new antlr.ATNDeserializer().deserialize(ExpressionLexer._serializedATN);
        }

        return ExpressionLexer.__ATN;
    }


    private static readonly vocabulary = new antlr.Vocabulary(ExpressionLexer.literalNames, ExpressionLexer.symbolicNames, []);

    public override get vocabulary(): antlr.Vocabulary {
        return ExpressionLexer.vocabulary;
    }

    private static readonly decisionsToDFA = ExpressionLexer._ATN.decisionToState.map( (ds: antlr.DecisionState, index: number) => new antlr.DFA(ds, index) );
}