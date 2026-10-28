// @ts-nocheck

import * as antlr from "antlr4ng";
import { Token } from "antlr4ng";

// for running tests with parameters, TODO: discuss strategy for typed parameters in CI
// eslint-disable-next-line no-unused-vars
type int = number;


export class ExpressionParser extends antlr.Parser {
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
    public static readonly RULE_constraint = 0;
    public static readonly RULE_expression = 1;
    public static readonly RULE_term = 2;
    public static readonly RULE_quantity = 3;
    public static readonly RULE_reference = 4;
    public static readonly RULE_filters = 5;
    public static readonly RULE_filter = 6;
    public static readonly RULE_name = 7;
    public static readonly RULE_value = 8;
    public static readonly RULE_sense = 9;

    public static readonly literalNames = [
        null, "'sum'", "'in'", "'=='", "'<='", "'>='", "'>'", "'<'", "'='", 
        "'+'", "'-'", "'*'", "'('", "')'", "'['", "']'", "','", "'.'"
    ];

    public static readonly symbolicNames = [
        null, "SUM", "IN", "EQ", "LE", "GE", "GT", "LT", "ASSIGN", "PLUS", 
        "MINUS", "STAR", "LPAR", "RPAR", "LSQB", "RSQB", "COMMA", "DOT", 
        "NUMBER", "WORD", "STRING", "OPEN_STRING", "WS", "UNREADABLE"
    ];
    public static readonly ruleNames = [
        "constraint", "expression", "term", "quantity", "reference", "filters", 
        "filter", "name", "value", "sense",
    ];

    public get grammarFileName(): string { return "Expression.g4"; }
    public get literalNames(): (string | null)[] { return ExpressionParser.literalNames; }
    public get symbolicNames(): (string | null)[] { return ExpressionParser.symbolicNames; }
    public get ruleNames(): string[] { return ExpressionParser.ruleNames; }
    public get serializedATN(): number[] { return ExpressionParser._serializedATN; }

    protected createFailedPredicateException(predicate?: string, message?: string): antlr.FailedPredicateException {
        return new antlr.FailedPredicateException(this, predicate, message);
    }

    public constructor(input: antlr.TokenStream) {
        super(input);
        this.interpreter = new antlr.ParserATNSimulator(this, ExpressionParser._ATN, ExpressionParser.decisionsToDFA, new antlr.PredictionContextCache());
    }
    public constraint(): ConstraintContext {
        let localContext = new ConstraintContext(this.context, this.state);
        this.enterRule(localContext, 0, ExpressionParser.RULE_constraint);
        try {
            this.enterOuterAlt(localContext, 1);
            {
            this.state = 20;
            this.expression();
            this.state = 21;
            this.sense();
            this.state = 22;
            this.expression();
            this.state = 23;
            this.match(ExpressionParser.EOF);
            }
        }
        catch (re) {
            if (re instanceof antlr.RecognitionException) {
                this.errorHandler.reportError(this, re);
                this.errorHandler.recover(this, re);
            } else {
                throw re;
            }
        }
        finally {
            this.exitRule();
        }
        return localContext;
    }
    public expression(): ExpressionContext {
        let localContext = new ExpressionContext(this.context, this.state);
        this.enterRule(localContext, 2, ExpressionParser.RULE_expression);
        let _la: number;
        try {
            this.enterOuterAlt(localContext, 1);
            {
            this.state = 25;
            this.term();
            this.state = 30;
            this.errorHandler.sync(this);
            _la = this.tokenStream.LA(1);
            while (_la === 9 || _la === 10) {
                {
                {
                this.state = 26;
                _la = this.tokenStream.LA(1);
                if(!(_la === 9 || _la === 10)) {
                this.errorHandler.recoverInline(this);
                }
                else {
                    this.errorHandler.reportMatch(this);
                    this.consume();
                }
                this.state = 27;
                this.term();
                }
                }
                this.state = 32;
                this.errorHandler.sync(this);
                _la = this.tokenStream.LA(1);
            }
            }
        }
        catch (re) {
            if (re instanceof antlr.RecognitionException) {
                this.errorHandler.reportError(this, re);
                this.errorHandler.recover(this, re);
            } else {
                throw re;
            }
        }
        finally {
            this.exitRule();
        }
        return localContext;
    }
    public term(): TermContext {
        let localContext = new TermContext(this.context, this.state);
        this.enterRule(localContext, 4, ExpressionParser.RULE_term);
        let _la: number;
        try {
            this.enterOuterAlt(localContext, 1);
            {
            this.state = 34;
            this.errorHandler.sync(this);
            _la = this.tokenStream.LA(1);
            if (_la === 10) {
                {
                this.state = 33;
                this.match(ExpressionParser.MINUS);
                }
            }

            this.state = 42;
            this.errorHandler.sync(this);
            switch (this.tokenStream.LA(1)) {
            case ExpressionParser.NUMBER:
                {
                this.state = 36;
                this.match(ExpressionParser.NUMBER);
                this.state = 39;
                this.errorHandler.sync(this);
                _la = this.tokenStream.LA(1);
                if (_la === 11) {
                    {
                    this.state = 37;
                    this.match(ExpressionParser.STAR);
                    this.state = 38;
                    this.quantity();
                    }
                }

                }
                break;
            case ExpressionParser.SUM:
                {
                this.state = 41;
                this.quantity();
                }
                break;
            default:
                throw new antlr.NoViableAltException(this);
            }
            }
        }
        catch (re) {
            if (re instanceof antlr.RecognitionException) {
                this.errorHandler.reportError(this, re);
                this.errorHandler.recover(this, re);
            } else {
                throw re;
            }
        }
        finally {
            this.exitRule();
        }
        return localContext;
    }
    public quantity(): QuantityContext {
        let localContext = new QuantityContext(this.context, this.state);
        this.enterRule(localContext, 6, ExpressionParser.RULE_quantity);
        try {
            this.enterOuterAlt(localContext, 1);
            {
            this.state = 44;
            this.match(ExpressionParser.SUM);
            this.state = 45;
            this.match(ExpressionParser.LPAR);
            this.state = 46;
            this.reference();
            this.state = 47;
            this.match(ExpressionParser.RPAR);
            }
        }
        catch (re) {
            if (re instanceof antlr.RecognitionException) {
                this.errorHandler.reportError(this, re);
                this.errorHandler.recover(this, re);
            } else {
                throw re;
            }
        }
        finally {
            this.exitRule();
        }
        return localContext;
    }
    public reference(): ReferenceContext {
        let localContext = new ReferenceContext(this.context, this.state);
        this.enterRule(localContext, 8, ExpressionParser.RULE_reference);
        let _la: number;
        try {
            this.enterOuterAlt(localContext, 1);
            {
            this.state = 49;
            this.name();
            this.state = 51;
            this.errorHandler.sync(this);
            _la = this.tokenStream.LA(1);
            if (_la === 14) {
                {
                this.state = 50;
                this.filters();
                }
            }

            this.state = 53;
            this.match(ExpressionParser.DOT);
            this.state = 54;
            this.name();
            }
        }
        catch (re) {
            if (re instanceof antlr.RecognitionException) {
                this.errorHandler.reportError(this, re);
                this.errorHandler.recover(this, re);
            } else {
                throw re;
            }
        }
        finally {
            this.exitRule();
        }
        return localContext;
    }
    public filters(): FiltersContext {
        let localContext = new FiltersContext(this.context, this.state);
        this.enterRule(localContext, 10, ExpressionParser.RULE_filters);
        let _la: number;
        try {
            this.enterOuterAlt(localContext, 1);
            {
            this.state = 56;
            this.match(ExpressionParser.LSQB);
            this.state = 57;
            this.filter();
            this.state = 62;
            this.errorHandler.sync(this);
            _la = this.tokenStream.LA(1);
            while (_la === 16) {
                {
                {
                this.state = 58;
                this.match(ExpressionParser.COMMA);
                this.state = 59;
                this.filter();
                }
                }
                this.state = 64;
                this.errorHandler.sync(this);
                _la = this.tokenStream.LA(1);
            }
            this.state = 65;
            this.match(ExpressionParser.RSQB);
            }
        }
        catch (re) {
            if (re instanceof antlr.RecognitionException) {
                this.errorHandler.reportError(this, re);
                this.errorHandler.recover(this, re);
            } else {
                throw re;
            }
        }
        finally {
            this.exitRule();
        }
        return localContext;
    }
    public filter(): FilterContext {
        let localContext = new FilterContext(this.context, this.state);
        this.enterRule(localContext, 12, ExpressionParser.RULE_filter);
        let _la: number;
        try {
            this.enterOuterAlt(localContext, 1);
            {
            this.state = 67;
            this.name();
            this.state = 82;
            this.errorHandler.sync(this);
            switch (this.tokenStream.LA(1)) {
            case ExpressionParser.ASSIGN:
                {
                this.state = 68;
                this.match(ExpressionParser.ASSIGN);
                this.state = 69;
                this.value();
                }
                break;
            case ExpressionParser.IN:
                {
                this.state = 70;
                this.match(ExpressionParser.IN);
                this.state = 71;
                this.match(ExpressionParser.LPAR);
                this.state = 72;
                this.value();
                this.state = 77;
                this.errorHandler.sync(this);
                _la = this.tokenStream.LA(1);
                while (_la === 16) {
                    {
                    {
                    this.state = 73;
                    this.match(ExpressionParser.COMMA);
                    this.state = 74;
                    this.value();
                    }
                    }
                    this.state = 79;
                    this.errorHandler.sync(this);
                    _la = this.tokenStream.LA(1);
                }
                this.state = 80;
                this.match(ExpressionParser.RPAR);
                }
                break;
            default:
                throw new antlr.NoViableAltException(this);
            }
            }
        }
        catch (re) {
            if (re instanceof antlr.RecognitionException) {
                this.errorHandler.reportError(this, re);
                this.errorHandler.recover(this, re);
            } else {
                throw re;
            }
        }
        finally {
            this.exitRule();
        }
        return localContext;
    }
    public name(): NameContext {
        let localContext = new NameContext(this.context, this.state);
        this.enterRule(localContext, 14, ExpressionParser.RULE_name);
        let _la: number;
        try {
            this.enterOuterAlt(localContext, 1);
            {
            this.state = 84;
            _la = this.tokenStream.LA(1);
            if(!((((_la) & ~0x1F) === 0 && ((1 << _la) & 524294) !== 0))) {
            this.errorHandler.recoverInline(this);
            }
            else {
                this.errorHandler.reportMatch(this);
                this.consume();
            }
            }
        }
        catch (re) {
            if (re instanceof antlr.RecognitionException) {
                this.errorHandler.reportError(this, re);
                this.errorHandler.recover(this, re);
            } else {
                throw re;
            }
        }
        finally {
            this.exitRule();
        }
        return localContext;
    }
    public value(): ValueContext {
        let localContext = new ValueContext(this.context, this.state);
        this.enterRule(localContext, 16, ExpressionParser.RULE_value);
        let _la: number;
        try {
            this.enterOuterAlt(localContext, 1);
            {
            this.state = 86;
            _la = this.tokenStream.LA(1);
            if(!((((_la) & ~0x1F) === 0 && ((1 << _la) & 1835014) !== 0))) {
            this.errorHandler.recoverInline(this);
            }
            else {
                this.errorHandler.reportMatch(this);
                this.consume();
            }
            }
        }
        catch (re) {
            if (re instanceof antlr.RecognitionException) {
                this.errorHandler.reportError(this, re);
                this.errorHandler.recover(this, re);
            } else {
                throw re;
            }
        }
        finally {
            this.exitRule();
        }
        return localContext;
    }
    public sense(): SenseContext {
        let localContext = new SenseContext(this.context, this.state);
        this.enterRule(localContext, 18, ExpressionParser.RULE_sense);
        let _la: number;
        try {
            this.enterOuterAlt(localContext, 1);
            {
            this.state = 88;
            _la = this.tokenStream.LA(1);
            if(!((((_la) & ~0x1F) === 0 && ((1 << _la) & 504) !== 0))) {
            this.errorHandler.recoverInline(this);
            }
            else {
                this.errorHandler.reportMatch(this);
                this.consume();
            }
            }
        }
        catch (re) {
            if (re instanceof antlr.RecognitionException) {
                this.errorHandler.reportError(this, re);
                this.errorHandler.recover(this, re);
            } else {
                throw re;
            }
        }
        finally {
            this.exitRule();
        }
        return localContext;
    }

    public static readonly _serializedATN: number[] = [
        4,1,23,91,2,0,7,0,2,1,7,1,2,2,7,2,2,3,7,3,2,4,7,4,2,5,7,5,2,6,7,
        6,2,7,7,7,2,8,7,8,2,9,7,9,1,0,1,0,1,0,1,0,1,0,1,1,1,1,1,1,5,1,29,
        8,1,10,1,12,1,32,9,1,1,2,3,2,35,8,2,1,2,1,2,1,2,3,2,40,8,2,1,2,3,
        2,43,8,2,1,3,1,3,1,3,1,3,1,3,1,4,1,4,3,4,52,8,4,1,4,1,4,1,4,1,5,
        1,5,1,5,1,5,5,5,61,8,5,10,5,12,5,64,9,5,1,5,1,5,1,6,1,6,1,6,1,6,
        1,6,1,6,1,6,1,6,5,6,76,8,6,10,6,12,6,79,9,6,1,6,1,6,3,6,83,8,6,1,
        7,1,7,1,8,1,8,1,9,1,9,1,9,0,0,10,0,2,4,6,8,10,12,14,16,18,0,4,1,
        0,9,10,2,0,1,2,19,19,2,0,1,2,18,20,1,0,3,8,88,0,20,1,0,0,0,2,25,
        1,0,0,0,4,34,1,0,0,0,6,44,1,0,0,0,8,49,1,0,0,0,10,56,1,0,0,0,12,
        67,1,0,0,0,14,84,1,0,0,0,16,86,1,0,0,0,18,88,1,0,0,0,20,21,3,2,1,
        0,21,22,3,18,9,0,22,23,3,2,1,0,23,24,5,0,0,1,24,1,1,0,0,0,25,30,
        3,4,2,0,26,27,7,0,0,0,27,29,3,4,2,0,28,26,1,0,0,0,29,32,1,0,0,0,
        30,28,1,0,0,0,30,31,1,0,0,0,31,3,1,0,0,0,32,30,1,0,0,0,33,35,5,10,
        0,0,34,33,1,0,0,0,34,35,1,0,0,0,35,42,1,0,0,0,36,39,5,18,0,0,37,
        38,5,11,0,0,38,40,3,6,3,0,39,37,1,0,0,0,39,40,1,0,0,0,40,43,1,0,
        0,0,41,43,3,6,3,0,42,36,1,0,0,0,42,41,1,0,0,0,43,5,1,0,0,0,44,45,
        5,1,0,0,45,46,5,12,0,0,46,47,3,8,4,0,47,48,5,13,0,0,48,7,1,0,0,0,
        49,51,3,14,7,0,50,52,3,10,5,0,51,50,1,0,0,0,51,52,1,0,0,0,52,53,
        1,0,0,0,53,54,5,17,0,0,54,55,3,14,7,0,55,9,1,0,0,0,56,57,5,14,0,
        0,57,62,3,12,6,0,58,59,5,16,0,0,59,61,3,12,6,0,60,58,1,0,0,0,61,
        64,1,0,0,0,62,60,1,0,0,0,62,63,1,0,0,0,63,65,1,0,0,0,64,62,1,0,0,
        0,65,66,5,15,0,0,66,11,1,0,0,0,67,82,3,14,7,0,68,69,5,8,0,0,69,83,
        3,16,8,0,70,71,5,2,0,0,71,72,5,12,0,0,72,77,3,16,8,0,73,74,5,16,
        0,0,74,76,3,16,8,0,75,73,1,0,0,0,76,79,1,0,0,0,77,75,1,0,0,0,77,
        78,1,0,0,0,78,80,1,0,0,0,79,77,1,0,0,0,80,81,5,13,0,0,81,83,1,0,
        0,0,82,68,1,0,0,0,82,70,1,0,0,0,83,13,1,0,0,0,84,85,7,1,0,0,85,15,
        1,0,0,0,86,87,7,2,0,0,87,17,1,0,0,0,88,89,7,3,0,0,89,19,1,0,0,0,
        8,30,34,39,42,51,62,77,82
    ];

    private static __ATN: antlr.ATN;
    public static get _ATN(): antlr.ATN {
        if (!ExpressionParser.__ATN) {
            ExpressionParser.__ATN = new antlr.ATNDeserializer().deserialize(ExpressionParser._serializedATN);
        }

        return ExpressionParser.__ATN;
    }


    private static readonly vocabulary = new antlr.Vocabulary(ExpressionParser.literalNames, ExpressionParser.symbolicNames, []);

    public override get vocabulary(): antlr.Vocabulary {
        return ExpressionParser.vocabulary;
    }

    private static readonly decisionsToDFA = ExpressionParser._ATN.decisionToState.map( (ds: antlr.DecisionState, index: number) => new antlr.DFA(ds, index) );
}

export class ConstraintContext extends antlr.ParserRuleContext {
    public constructor(parent: antlr.ParserRuleContext | null, invokingState: number) {
        super(parent, invokingState);
    }
    public expression(): ExpressionContext[];
    public expression(i: number): ExpressionContext | null;
    public expression(i?: number): ExpressionContext[] | ExpressionContext | null {
        if (i === undefined) {
            return this.getRuleContexts(ExpressionContext);
        }

        return this.getRuleContext(i, ExpressionContext);
    }
    public sense(): SenseContext {
        return this.getRuleContext(0, SenseContext)!;
    }
    public EOF(): antlr.TerminalNode {
        return this.getToken(ExpressionParser.EOF, 0)!;
    }
    public override get ruleIndex(): number {
        return ExpressionParser.RULE_constraint;
    }
}


export class ExpressionContext extends antlr.ParserRuleContext {
    public constructor(parent: antlr.ParserRuleContext | null, invokingState: number) {
        super(parent, invokingState);
    }
    public term(): TermContext[];
    public term(i: number): TermContext | null;
    public term(i?: number): TermContext[] | TermContext | null {
        if (i === undefined) {
            return this.getRuleContexts(TermContext);
        }

        return this.getRuleContext(i, TermContext);
    }
    public PLUS(): antlr.TerminalNode[];
    public PLUS(i: number): antlr.TerminalNode | null;
    public PLUS(i?: number): antlr.TerminalNode | null | antlr.TerminalNode[] {
    	if (i === undefined) {
    		return this.getTokens(ExpressionParser.PLUS);
    	} else {
    		return this.getToken(ExpressionParser.PLUS, i);
    	}
    }
    public MINUS(): antlr.TerminalNode[];
    public MINUS(i: number): antlr.TerminalNode | null;
    public MINUS(i?: number): antlr.TerminalNode | null | antlr.TerminalNode[] {
    	if (i === undefined) {
    		return this.getTokens(ExpressionParser.MINUS);
    	} else {
    		return this.getToken(ExpressionParser.MINUS, i);
    	}
    }
    public override get ruleIndex(): number {
        return ExpressionParser.RULE_expression;
    }
}


export class TermContext extends antlr.ParserRuleContext {
    public constructor(parent: antlr.ParserRuleContext | null, invokingState: number) {
        super(parent, invokingState);
    }
    public NUMBER(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.NUMBER, 0);
    }
    public quantity(): QuantityContext | null {
        return this.getRuleContext(0, QuantityContext);
    }
    public MINUS(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.MINUS, 0);
    }
    public STAR(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.STAR, 0);
    }
    public override get ruleIndex(): number {
        return ExpressionParser.RULE_term;
    }
}


export class QuantityContext extends antlr.ParserRuleContext {
    public constructor(parent: antlr.ParserRuleContext | null, invokingState: number) {
        super(parent, invokingState);
    }
    public SUM(): antlr.TerminalNode {
        return this.getToken(ExpressionParser.SUM, 0)!;
    }
    public LPAR(): antlr.TerminalNode {
        return this.getToken(ExpressionParser.LPAR, 0)!;
    }
    public reference(): ReferenceContext {
        return this.getRuleContext(0, ReferenceContext)!;
    }
    public RPAR(): antlr.TerminalNode {
        return this.getToken(ExpressionParser.RPAR, 0)!;
    }
    public override get ruleIndex(): number {
        return ExpressionParser.RULE_quantity;
    }
}


export class ReferenceContext extends antlr.ParserRuleContext {
    public constructor(parent: antlr.ParserRuleContext | null, invokingState: number) {
        super(parent, invokingState);
    }
    public name(): NameContext[];
    public name(i: number): NameContext | null;
    public name(i?: number): NameContext[] | NameContext | null {
        if (i === undefined) {
            return this.getRuleContexts(NameContext);
        }

        return this.getRuleContext(i, NameContext);
    }
    public DOT(): antlr.TerminalNode {
        return this.getToken(ExpressionParser.DOT, 0)!;
    }
    public filters(): FiltersContext | null {
        return this.getRuleContext(0, FiltersContext);
    }
    public override get ruleIndex(): number {
        return ExpressionParser.RULE_reference;
    }
}


export class FiltersContext extends antlr.ParserRuleContext {
    public constructor(parent: antlr.ParserRuleContext | null, invokingState: number) {
        super(parent, invokingState);
    }
    public LSQB(): antlr.TerminalNode {
        return this.getToken(ExpressionParser.LSQB, 0)!;
    }
    public filter(): FilterContext[];
    public filter(i: number): FilterContext | null;
    public filter(i?: number): FilterContext[] | FilterContext | null {
        if (i === undefined) {
            return this.getRuleContexts(FilterContext);
        }

        return this.getRuleContext(i, FilterContext);
    }
    public RSQB(): antlr.TerminalNode {
        return this.getToken(ExpressionParser.RSQB, 0)!;
    }
    public COMMA(): antlr.TerminalNode[];
    public COMMA(i: number): antlr.TerminalNode | null;
    public COMMA(i?: number): antlr.TerminalNode | null | antlr.TerminalNode[] {
    	if (i === undefined) {
    		return this.getTokens(ExpressionParser.COMMA);
    	} else {
    		return this.getToken(ExpressionParser.COMMA, i);
    	}
    }
    public override get ruleIndex(): number {
        return ExpressionParser.RULE_filters;
    }
}


export class FilterContext extends antlr.ParserRuleContext {
    public constructor(parent: antlr.ParserRuleContext | null, invokingState: number) {
        super(parent, invokingState);
    }
    public name(): NameContext {
        return this.getRuleContext(0, NameContext)!;
    }
    public ASSIGN(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.ASSIGN, 0);
    }
    public value(): ValueContext[];
    public value(i: number): ValueContext | null;
    public value(i?: number): ValueContext[] | ValueContext | null {
        if (i === undefined) {
            return this.getRuleContexts(ValueContext);
        }

        return this.getRuleContext(i, ValueContext);
    }
    public IN(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.IN, 0);
    }
    public LPAR(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.LPAR, 0);
    }
    public RPAR(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.RPAR, 0);
    }
    public COMMA(): antlr.TerminalNode[];
    public COMMA(i: number): antlr.TerminalNode | null;
    public COMMA(i?: number): antlr.TerminalNode | null | antlr.TerminalNode[] {
    	if (i === undefined) {
    		return this.getTokens(ExpressionParser.COMMA);
    	} else {
    		return this.getToken(ExpressionParser.COMMA, i);
    	}
    }
    public override get ruleIndex(): number {
        return ExpressionParser.RULE_filter;
    }
}


export class NameContext extends antlr.ParserRuleContext {
    public constructor(parent: antlr.ParserRuleContext | null, invokingState: number) {
        super(parent, invokingState);
    }
    public WORD(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.WORD, 0);
    }
    public SUM(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.SUM, 0);
    }
    public IN(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.IN, 0);
    }
    public override get ruleIndex(): number {
        return ExpressionParser.RULE_name;
    }
}


export class ValueContext extends antlr.ParserRuleContext {
    public constructor(parent: antlr.ParserRuleContext | null, invokingState: number) {
        super(parent, invokingState);
    }
    public STRING(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.STRING, 0);
    }
    public WORD(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.WORD, 0);
    }
    public NUMBER(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.NUMBER, 0);
    }
    public SUM(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.SUM, 0);
    }
    public IN(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.IN, 0);
    }
    public override get ruleIndex(): number {
        return ExpressionParser.RULE_value;
    }
}


export class SenseContext extends antlr.ParserRuleContext {
    public constructor(parent: antlr.ParserRuleContext | null, invokingState: number) {
        super(parent, invokingState);
    }
    public EQ(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.EQ, 0);
    }
    public LE(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.LE, 0);
    }
    public GE(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.GE, 0);
    }
    public GT(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.GT, 0);
    }
    public LT(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.LT, 0);
    }
    public ASSIGN(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.ASSIGN, 0);
    }
    public override get ruleIndex(): number {
        return ExpressionParser.RULE_sense;
    }
}
