// @ts-nocheck

import * as antlr from "antlr4ng";
import { Token } from "antlr4ng";

// for running tests with parameters, TODO: discuss strategy for typed parameters in CI
// eslint-disable-next-line no-unused-vars
type int = number;


export class ExpressionParser extends antlr.Parser {
    public static readonly IN = 1;
    public static readonly NOT = 2;
    public static readonly LIKE = 3;
    public static readonly OVER = 4;
    public static readonly EQ = 5;
    public static readonly NE = 6;
    public static readonly LE = 7;
    public static readonly GE = 8;
    public static readonly GT = 9;
    public static readonly LT = 10;
    public static readonly ASSIGN = 11;
    public static readonly PLUS = 12;
    public static readonly MINUS = 13;
    public static readonly STAR = 14;
    public static readonly SLASH = 15;
    public static readonly LPAR = 16;
    public static readonly RPAR = 17;
    public static readonly LSQB = 18;
    public static readonly RSQB = 19;
    public static readonly COMMA = 20;
    public static readonly DOT = 21;
    public static readonly NUMBER = 22;
    public static readonly WORD = 23;
    public static readonly STRING = 24;
    public static readonly OPEN_STRING = 25;
    public static readonly WS = 26;
    public static readonly UNREADABLE = 27;
    public static readonly RULE_constraint = 0;
    public static readonly RULE_expression = 1;
    public static readonly RULE_term = 2;
    public static readonly RULE_factor = 3;
    public static readonly RULE_arguments = 4;
    public static readonly RULE_argument = 5;
    public static readonly RULE_reference = 6;
    public static readonly RULE_selection = 7;
    public static readonly RULE_names = 8;
    public static readonly RULE_filter = 9;
    public static readonly RULE_values = 10;
    public static readonly RULE_number = 11;
    public static readonly RULE_name = 12;
    public static readonly RULE_value = 13;
    public static readonly RULE_sense = 14;

    public static readonly literalNames = [
        null, "'in'", "'not'", "'like'", "'over'", "'=='", "'!='", "'<='", 
        "'>='", "'>'", "'<'", "'='", "'+'", "'-'", "'*'", "'/'", "'('", 
        "')'", "'['", "']'", "','", "'.'"
    ];

    public static readonly symbolicNames = [
        null, "IN", "NOT", "LIKE", "OVER", "EQ", "NE", "LE", "GE", "GT", 
        "LT", "ASSIGN", "PLUS", "MINUS", "STAR", "SLASH", "LPAR", "RPAR", 
        "LSQB", "RSQB", "COMMA", "DOT", "NUMBER", "WORD", "STRING", "OPEN_STRING", 
        "WS", "UNREADABLE"
    ];
    public static readonly ruleNames = [
        "constraint", "expression", "term", "factor", "arguments", "argument", 
        "reference", "selection", "names", "filter", "values", "number", 
        "name", "value", "sense",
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
            this.state = 30;
            this.expression();
            this.state = 31;
            this.sense();
            this.state = 32;
            this.expression();
            this.state = 33;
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
            this.state = 35;
            this.term();
            this.state = 40;
            this.errorHandler.sync(this);
            _la = this.tokenStream.LA(1);
            while (_la === 12 || _la === 13) {
                {
                {
                this.state = 36;
                _la = this.tokenStream.LA(1);
                if(!(_la === 12 || _la === 13)) {
                this.errorHandler.recoverInline(this);
                }
                else {
                    this.errorHandler.reportMatch(this);
                    this.consume();
                }
                this.state = 37;
                this.term();
                }
                }
                this.state = 42;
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
            this.state = 43;
            this.factor();
            this.state = 48;
            this.errorHandler.sync(this);
            _la = this.tokenStream.LA(1);
            while (_la === 14 || _la === 15) {
                {
                {
                this.state = 44;
                _la = this.tokenStream.LA(1);
                if(!(_la === 14 || _la === 15)) {
                this.errorHandler.recoverInline(this);
                }
                else {
                    this.errorHandler.reportMatch(this);
                    this.consume();
                }
                this.state = 45;
                this.factor();
                }
                }
                this.state = 50;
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
    public factor(): FactorContext {
        let localContext = new FactorContext(this.context, this.state);
        this.enterRule(localContext, 6, ExpressionParser.RULE_factor);
        try {
            this.state = 63;
            this.errorHandler.sync(this);
            switch (this.tokenStream.LA(1)) {
            case ExpressionParser.MINUS:
                this.enterOuterAlt(localContext, 1);
                {
                this.state = 51;
                this.match(ExpressionParser.MINUS);
                this.state = 52;
                this.factor();
                }
                break;
            case ExpressionParser.NUMBER:
                this.enterOuterAlt(localContext, 2);
                {
                this.state = 53;
                this.match(ExpressionParser.NUMBER);
                }
                break;
            case ExpressionParser.LPAR:
                this.enterOuterAlt(localContext, 3);
                {
                this.state = 54;
                this.match(ExpressionParser.LPAR);
                this.state = 55;
                this.expression();
                this.state = 56;
                this.match(ExpressionParser.RPAR);
                }
                break;
            case ExpressionParser.IN:
            case ExpressionParser.NOT:
            case ExpressionParser.LIKE:
            case ExpressionParser.WORD:
                this.enterOuterAlt(localContext, 4);
                {
                this.state = 58;
                this.name();
                this.state = 61;
                this.errorHandler.sync(this);
                switch (this.tokenStream.LA(1)) {
                case ExpressionParser.LPAR:
                    {
                    this.state = 59;
                    this.arguments();
                    }
                    break;
                case ExpressionParser.EOF:
                case ExpressionParser.EQ:
                case ExpressionParser.LE:
                case ExpressionParser.GE:
                case ExpressionParser.GT:
                case ExpressionParser.LT:
                case ExpressionParser.ASSIGN:
                case ExpressionParser.PLUS:
                case ExpressionParser.MINUS:
                case ExpressionParser.STAR:
                case ExpressionParser.SLASH:
                case ExpressionParser.RPAR:
                case ExpressionParser.LSQB:
                case ExpressionParser.COMMA:
                case ExpressionParser.DOT:
                    {
                    this.state = 60;
                    this.reference();
                    }
                    break;
                default:
                    throw new antlr.NoViableAltException(this);
                }
                }
                break;
            default:
                throw new antlr.NoViableAltException(this);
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
    public arguments(): ArgumentsContext {
        let localContext = new ArgumentsContext(this.context, this.state);
        this.enterRule(localContext, 8, ExpressionParser.RULE_arguments);
        let _la: number;
        try {
            this.enterOuterAlt(localContext, 1);
            {
            this.state = 65;
            this.match(ExpressionParser.LPAR);
            this.state = 74;
            this.errorHandler.sync(this);
            _la = this.tokenStream.LA(1);
            if ((((_la) & ~0x1F) === 0 && ((1 << _la) & 12656670) !== 0)) {
                {
                this.state = 66;
                this.argument();
                this.state = 71;
                this.errorHandler.sync(this);
                _la = this.tokenStream.LA(1);
                while (_la === 20) {
                    {
                    {
                    this.state = 67;
                    this.match(ExpressionParser.COMMA);
                    this.state = 68;
                    this.argument();
                    }
                    }
                    this.state = 73;
                    this.errorHandler.sync(this);
                    _la = this.tokenStream.LA(1);
                }
                }
            }

            this.state = 76;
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
    public argument(): ArgumentContext {
        let localContext = new ArgumentContext(this.context, this.state);
        this.enterRule(localContext, 10, ExpressionParser.RULE_argument);
        try {
            this.state = 82;
            this.errorHandler.sync(this);
            switch (this.tokenStream.LA(1)) {
            case ExpressionParser.OVER:
                this.enterOuterAlt(localContext, 1);
                {
                this.state = 78;
                this.match(ExpressionParser.OVER);
                this.state = 79;
                this.match(ExpressionParser.ASSIGN);
                this.state = 80;
                this.name();
                }
                break;
            case ExpressionParser.IN:
            case ExpressionParser.NOT:
            case ExpressionParser.LIKE:
            case ExpressionParser.MINUS:
            case ExpressionParser.LPAR:
            case ExpressionParser.NUMBER:
            case ExpressionParser.WORD:
                this.enterOuterAlt(localContext, 2);
                {
                this.state = 81;
                this.expression();
                }
                break;
            default:
                throw new antlr.NoViableAltException(this);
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
        this.enterRule(localContext, 12, ExpressionParser.RULE_reference);
        let _la: number;
        try {
            this.enterOuterAlt(localContext, 1);
            {
            this.state = 85;
            this.errorHandler.sync(this);
            _la = this.tokenStream.LA(1);
            if (_la === 18) {
                {
                this.state = 84;
                this.selection();
                }
            }

            this.state = 93;
            this.errorHandler.sync(this);
            _la = this.tokenStream.LA(1);
            if (_la === 21) {
                {
                this.state = 87;
                this.match(ExpressionParser.DOT);
                this.state = 88;
                this.name();
                this.state = 91;
                this.errorHandler.sync(this);
                _la = this.tokenStream.LA(1);
                if (_la === 21) {
                    {
                    this.state = 89;
                    this.match(ExpressionParser.DOT);
                    this.state = 90;
                    this.name();
                    }
                }

                }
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
    public selection(): SelectionContext {
        let localContext = new SelectionContext(this.context, this.state);
        this.enterRule(localContext, 14, ExpressionParser.RULE_selection);
        let _la: number;
        try {
            this.enterOuterAlt(localContext, 1);
            {
            this.state = 95;
            this.match(ExpressionParser.LSQB);
            this.state = 105;
            this.errorHandler.sync(this);
            switch (this.tokenStream.LA(1)) {
            case ExpressionParser.STRING:
                {
                this.state = 96;
                this.names();
                }
                break;
            case ExpressionParser.IN:
            case ExpressionParser.NOT:
            case ExpressionParser.LIKE:
            case ExpressionParser.WORD:
                {
                this.state = 97;
                this.filter();
                this.state = 102;
                this.errorHandler.sync(this);
                _la = this.tokenStream.LA(1);
                while (_la === 20) {
                    {
                    {
                    this.state = 98;
                    this.match(ExpressionParser.COMMA);
                    this.state = 99;
                    this.filter();
                    }
                    }
                    this.state = 104;
                    this.errorHandler.sync(this);
                    _la = this.tokenStream.LA(1);
                }
                }
                break;
            default:
                throw new antlr.NoViableAltException(this);
            }
            this.state = 107;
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
    public names(): NamesContext {
        let localContext = new NamesContext(this.context, this.state);
        this.enterRule(localContext, 16, ExpressionParser.RULE_names);
        let _la: number;
        try {
            this.enterOuterAlt(localContext, 1);
            {
            this.state = 109;
            this.match(ExpressionParser.STRING);
            this.state = 114;
            this.errorHandler.sync(this);
            _la = this.tokenStream.LA(1);
            while (_la === 20) {
                {
                {
                this.state = 110;
                this.match(ExpressionParser.COMMA);
                this.state = 111;
                this.match(ExpressionParser.STRING);
                }
                }
                this.state = 116;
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
    public filter(): FilterContext {
        let localContext = new FilterContext(this.context, this.state);
        this.enterRule(localContext, 18, ExpressionParser.RULE_filter);
        let _la: number;
        try {
            this.enterOuterAlt(localContext, 1);
            {
            this.state = 117;
            this.name();
            this.state = 120;
            this.errorHandler.sync(this);
            _la = this.tokenStream.LA(1);
            if (_la === 21) {
                {
                this.state = 118;
                this.match(ExpressionParser.DOT);
                this.state = 119;
                this.name();
                }
            }

            this.state = 135;
            this.errorHandler.sync(this);
            switch (this.tokenStream.LA(1)) {
            case ExpressionParser.ASSIGN:
                {
                this.state = 122;
                this.match(ExpressionParser.ASSIGN);
                this.state = 123;
                this.value();
                }
                break;
            case ExpressionParser.NE:
                {
                this.state = 124;
                this.match(ExpressionParser.NE);
                this.state = 125;
                this.value();
                }
                break;
            case ExpressionParser.LE:
            case ExpressionParser.GE:
            case ExpressionParser.GT:
            case ExpressionParser.LT:
                {
                this.state = 126;
                _la = this.tokenStream.LA(1);
                if(!((((_la) & ~0x1F) === 0 && ((1 << _la) & 1920) !== 0))) {
                this.errorHandler.recoverInline(this);
                }
                else {
                    this.errorHandler.reportMatch(this);
                    this.consume();
                }
                this.state = 127;
                this.number_();
                }
                break;
            case ExpressionParser.IN:
                {
                this.state = 128;
                this.match(ExpressionParser.IN);
                this.state = 129;
                this.values();
                }
                break;
            case ExpressionParser.NOT:
                {
                this.state = 130;
                this.match(ExpressionParser.NOT);
                this.state = 131;
                this.match(ExpressionParser.IN);
                this.state = 132;
                this.values();
                }
                break;
            case ExpressionParser.LIKE:
                {
                this.state = 133;
                this.match(ExpressionParser.LIKE);
                this.state = 134;
                this.value();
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
    public values(): ValuesContext {
        let localContext = new ValuesContext(this.context, this.state);
        this.enterRule(localContext, 20, ExpressionParser.RULE_values);
        let _la: number;
        try {
            this.enterOuterAlt(localContext, 1);
            {
            this.state = 137;
            this.match(ExpressionParser.LPAR);
            this.state = 138;
            this.value();
            this.state = 143;
            this.errorHandler.sync(this);
            _la = this.tokenStream.LA(1);
            while (_la === 20) {
                {
                {
                this.state = 139;
                this.match(ExpressionParser.COMMA);
                this.state = 140;
                this.value();
                }
                }
                this.state = 145;
                this.errorHandler.sync(this);
                _la = this.tokenStream.LA(1);
            }
            this.state = 146;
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
    public number_(): NumberContext {
        let localContext = new NumberContext(this.context, this.state);
        this.enterRule(localContext, 22, ExpressionParser.RULE_number);
        let _la: number;
        try {
            this.enterOuterAlt(localContext, 1);
            {
            this.state = 149;
            this.errorHandler.sync(this);
            _la = this.tokenStream.LA(1);
            if (_la === 13) {
                {
                this.state = 148;
                this.match(ExpressionParser.MINUS);
                }
            }

            this.state = 151;
            this.match(ExpressionParser.NUMBER);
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
        this.enterRule(localContext, 24, ExpressionParser.RULE_name);
        let _la: number;
        try {
            this.enterOuterAlt(localContext, 1);
            {
            this.state = 153;
            _la = this.tokenStream.LA(1);
            if(!((((_la) & ~0x1F) === 0 && ((1 << _la) & 8388622) !== 0))) {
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
        this.enterRule(localContext, 26, ExpressionParser.RULE_value);
        let _la: number;
        try {
            this.enterOuterAlt(localContext, 1);
            {
            this.state = 155;
            _la = this.tokenStream.LA(1);
            if(!((((_la) & ~0x1F) === 0 && ((1 << _la) & 29360142) !== 0))) {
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
        this.enterRule(localContext, 28, ExpressionParser.RULE_sense);
        let _la: number;
        try {
            this.enterOuterAlt(localContext, 1);
            {
            this.state = 157;
            _la = this.tokenStream.LA(1);
            if(!((((_la) & ~0x1F) === 0 && ((1 << _la) & 4000) !== 0))) {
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
        4,1,27,160,2,0,7,0,2,1,7,1,2,2,7,2,2,3,7,3,2,4,7,4,2,5,7,5,2,6,7,
        6,2,7,7,7,2,8,7,8,2,9,7,9,2,10,7,10,2,11,7,11,2,12,7,12,2,13,7,13,
        2,14,7,14,1,0,1,0,1,0,1,0,1,0,1,1,1,1,1,1,5,1,39,8,1,10,1,12,1,42,
        9,1,1,2,1,2,1,2,5,2,47,8,2,10,2,12,2,50,9,2,1,3,1,3,1,3,1,3,1,3,
        1,3,1,3,1,3,1,3,1,3,3,3,62,8,3,3,3,64,8,3,1,4,1,4,1,4,1,4,5,4,70,
        8,4,10,4,12,4,73,9,4,3,4,75,8,4,1,4,1,4,1,5,1,5,1,5,1,5,3,5,83,8,
        5,1,6,3,6,86,8,6,1,6,1,6,1,6,1,6,3,6,92,8,6,3,6,94,8,6,1,7,1,7,1,
        7,1,7,1,7,5,7,101,8,7,10,7,12,7,104,9,7,3,7,106,8,7,1,7,1,7,1,8,
        1,8,1,8,5,8,113,8,8,10,8,12,8,116,9,8,1,9,1,9,1,9,3,9,121,8,9,1,
        9,1,9,1,9,1,9,1,9,1,9,1,9,1,9,1,9,1,9,1,9,1,9,1,9,3,9,136,8,9,1,
        10,1,10,1,10,1,10,5,10,142,8,10,10,10,12,10,145,9,10,1,10,1,10,1,
        11,3,11,150,8,11,1,11,1,11,1,12,1,12,1,13,1,13,1,14,1,14,1,14,0,
        0,15,0,2,4,6,8,10,12,14,16,18,20,22,24,26,28,0,6,1,0,12,13,1,0,14,
        15,1,0,7,10,2,0,1,3,23,23,2,0,1,3,22,24,2,0,5,5,7,11,167,0,30,1,
        0,0,0,2,35,1,0,0,0,4,43,1,0,0,0,6,63,1,0,0,0,8,65,1,0,0,0,10,82,
        1,0,0,0,12,85,1,0,0,0,14,95,1,0,0,0,16,109,1,0,0,0,18,117,1,0,0,
        0,20,137,1,0,0,0,22,149,1,0,0,0,24,153,1,0,0,0,26,155,1,0,0,0,28,
        157,1,0,0,0,30,31,3,2,1,0,31,32,3,28,14,0,32,33,3,2,1,0,33,34,5,
        0,0,1,34,1,1,0,0,0,35,40,3,4,2,0,36,37,7,0,0,0,37,39,3,4,2,0,38,
        36,1,0,0,0,39,42,1,0,0,0,40,38,1,0,0,0,40,41,1,0,0,0,41,3,1,0,0,
        0,42,40,1,0,0,0,43,48,3,6,3,0,44,45,7,1,0,0,45,47,3,6,3,0,46,44,
        1,0,0,0,47,50,1,0,0,0,48,46,1,0,0,0,48,49,1,0,0,0,49,5,1,0,0,0,50,
        48,1,0,0,0,51,52,5,13,0,0,52,64,3,6,3,0,53,64,5,22,0,0,54,55,5,16,
        0,0,55,56,3,2,1,0,56,57,5,17,0,0,57,64,1,0,0,0,58,61,3,24,12,0,59,
        62,3,8,4,0,60,62,3,12,6,0,61,59,1,0,0,0,61,60,1,0,0,0,62,64,1,0,
        0,0,63,51,1,0,0,0,63,53,1,0,0,0,63,54,1,0,0,0,63,58,1,0,0,0,64,7,
        1,0,0,0,65,74,5,16,0,0,66,71,3,10,5,0,67,68,5,20,0,0,68,70,3,10,
        5,0,69,67,1,0,0,0,70,73,1,0,0,0,71,69,1,0,0,0,71,72,1,0,0,0,72,75,
        1,0,0,0,73,71,1,0,0,0,74,66,1,0,0,0,74,75,1,0,0,0,75,76,1,0,0,0,
        76,77,5,17,0,0,77,9,1,0,0,0,78,79,5,4,0,0,79,80,5,11,0,0,80,83,3,
        24,12,0,81,83,3,2,1,0,82,78,1,0,0,0,82,81,1,0,0,0,83,11,1,0,0,0,
        84,86,3,14,7,0,85,84,1,0,0,0,85,86,1,0,0,0,86,93,1,0,0,0,87,88,5,
        21,0,0,88,91,3,24,12,0,89,90,5,21,0,0,90,92,3,24,12,0,91,89,1,0,
        0,0,91,92,1,0,0,0,92,94,1,0,0,0,93,87,1,0,0,0,93,94,1,0,0,0,94,13,
        1,0,0,0,95,105,5,18,0,0,96,106,3,16,8,0,97,102,3,18,9,0,98,99,5,
        20,0,0,99,101,3,18,9,0,100,98,1,0,0,0,101,104,1,0,0,0,102,100,1,
        0,0,0,102,103,1,0,0,0,103,106,1,0,0,0,104,102,1,0,0,0,105,96,1,0,
        0,0,105,97,1,0,0,0,106,107,1,0,0,0,107,108,5,19,0,0,108,15,1,0,0,
        0,109,114,5,24,0,0,110,111,5,20,0,0,111,113,5,24,0,0,112,110,1,0,
        0,0,113,116,1,0,0,0,114,112,1,0,0,0,114,115,1,0,0,0,115,17,1,0,0,
        0,116,114,1,0,0,0,117,120,3,24,12,0,118,119,5,21,0,0,119,121,3,24,
        12,0,120,118,1,0,0,0,120,121,1,0,0,0,121,135,1,0,0,0,122,123,5,11,
        0,0,123,136,3,26,13,0,124,125,5,6,0,0,125,136,3,26,13,0,126,127,
        7,2,0,0,127,136,3,22,11,0,128,129,5,1,0,0,129,136,3,20,10,0,130,
        131,5,2,0,0,131,132,5,1,0,0,132,136,3,20,10,0,133,134,5,3,0,0,134,
        136,3,26,13,0,135,122,1,0,0,0,135,124,1,0,0,0,135,126,1,0,0,0,135,
        128,1,0,0,0,135,130,1,0,0,0,135,133,1,0,0,0,136,19,1,0,0,0,137,138,
        5,16,0,0,138,143,3,26,13,0,139,140,5,20,0,0,140,142,3,26,13,0,141,
        139,1,0,0,0,142,145,1,0,0,0,143,141,1,0,0,0,143,144,1,0,0,0,144,
        146,1,0,0,0,145,143,1,0,0,0,146,147,5,17,0,0,147,21,1,0,0,0,148,
        150,5,13,0,0,149,148,1,0,0,0,149,150,1,0,0,0,150,151,1,0,0,0,151,
        152,5,22,0,0,152,23,1,0,0,0,153,154,7,3,0,0,154,25,1,0,0,0,155,156,
        7,4,0,0,156,27,1,0,0,0,157,158,7,5,0,0,158,29,1,0,0,0,17,40,48,61,
        63,71,74,82,85,91,93,102,105,114,120,135,143,149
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
    public factor(): FactorContext[];
    public factor(i: number): FactorContext | null;
    public factor(i?: number): FactorContext[] | FactorContext | null {
        if (i === undefined) {
            return this.getRuleContexts(FactorContext);
        }

        return this.getRuleContext(i, FactorContext);
    }
    public STAR(): antlr.TerminalNode[];
    public STAR(i: number): antlr.TerminalNode | null;
    public STAR(i?: number): antlr.TerminalNode | null | antlr.TerminalNode[] {
    	if (i === undefined) {
    		return this.getTokens(ExpressionParser.STAR);
    	} else {
    		return this.getToken(ExpressionParser.STAR, i);
    	}
    }
    public SLASH(): antlr.TerminalNode[];
    public SLASH(i: number): antlr.TerminalNode | null;
    public SLASH(i?: number): antlr.TerminalNode | null | antlr.TerminalNode[] {
    	if (i === undefined) {
    		return this.getTokens(ExpressionParser.SLASH);
    	} else {
    		return this.getToken(ExpressionParser.SLASH, i);
    	}
    }
    public override get ruleIndex(): number {
        return ExpressionParser.RULE_term;
    }
}


export class FactorContext extends antlr.ParserRuleContext {
    public constructor(parent: antlr.ParserRuleContext | null, invokingState: number) {
        super(parent, invokingState);
    }
    public MINUS(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.MINUS, 0);
    }
    public factor(): FactorContext | null {
        return this.getRuleContext(0, FactorContext);
    }
    public NUMBER(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.NUMBER, 0);
    }
    public LPAR(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.LPAR, 0);
    }
    public expression(): ExpressionContext | null {
        return this.getRuleContext(0, ExpressionContext);
    }
    public RPAR(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.RPAR, 0);
    }
    public name(): NameContext | null {
        return this.getRuleContext(0, NameContext);
    }
    public arguments(): ArgumentsContext | null {
        return this.getRuleContext(0, ArgumentsContext);
    }
    public reference(): ReferenceContext | null {
        return this.getRuleContext(0, ReferenceContext);
    }
    public override get ruleIndex(): number {
        return ExpressionParser.RULE_factor;
    }
}


export class ArgumentsContext extends antlr.ParserRuleContext {
    public constructor(parent: antlr.ParserRuleContext | null, invokingState: number) {
        super(parent, invokingState);
    }
    public LPAR(): antlr.TerminalNode {
        return this.getToken(ExpressionParser.LPAR, 0)!;
    }
    public RPAR(): antlr.TerminalNode {
        return this.getToken(ExpressionParser.RPAR, 0)!;
    }
    public argument(): ArgumentContext[];
    public argument(i: number): ArgumentContext | null;
    public argument(i?: number): ArgumentContext[] | ArgumentContext | null {
        if (i === undefined) {
            return this.getRuleContexts(ArgumentContext);
        }

        return this.getRuleContext(i, ArgumentContext);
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
        return ExpressionParser.RULE_arguments;
    }
}


export class ArgumentContext extends antlr.ParserRuleContext {
    public constructor(parent: antlr.ParserRuleContext | null, invokingState: number) {
        super(parent, invokingState);
    }
    public OVER(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.OVER, 0);
    }
    public ASSIGN(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.ASSIGN, 0);
    }
    public name(): NameContext | null {
        return this.getRuleContext(0, NameContext);
    }
    public expression(): ExpressionContext | null {
        return this.getRuleContext(0, ExpressionContext);
    }
    public override get ruleIndex(): number {
        return ExpressionParser.RULE_argument;
    }
}


export class ReferenceContext extends antlr.ParserRuleContext {
    public constructor(parent: antlr.ParserRuleContext | null, invokingState: number) {
        super(parent, invokingState);
    }
    public selection(): SelectionContext | null {
        return this.getRuleContext(0, SelectionContext);
    }
    public DOT(): antlr.TerminalNode[];
    public DOT(i: number): antlr.TerminalNode | null;
    public DOT(i?: number): antlr.TerminalNode | null | antlr.TerminalNode[] {
    	if (i === undefined) {
    		return this.getTokens(ExpressionParser.DOT);
    	} else {
    		return this.getToken(ExpressionParser.DOT, i);
    	}
    }
    public name(): NameContext[];
    public name(i: number): NameContext | null;
    public name(i?: number): NameContext[] | NameContext | null {
        if (i === undefined) {
            return this.getRuleContexts(NameContext);
        }

        return this.getRuleContext(i, NameContext);
    }
    public override get ruleIndex(): number {
        return ExpressionParser.RULE_reference;
    }
}


export class SelectionContext extends antlr.ParserRuleContext {
    public constructor(parent: antlr.ParserRuleContext | null, invokingState: number) {
        super(parent, invokingState);
    }
    public LSQB(): antlr.TerminalNode {
        return this.getToken(ExpressionParser.LSQB, 0)!;
    }
    public RSQB(): antlr.TerminalNode {
        return this.getToken(ExpressionParser.RSQB, 0)!;
    }
    public names(): NamesContext | null {
        return this.getRuleContext(0, NamesContext);
    }
    public filter(): FilterContext[];
    public filter(i: number): FilterContext | null;
    public filter(i?: number): FilterContext[] | FilterContext | null {
        if (i === undefined) {
            return this.getRuleContexts(FilterContext);
        }

        return this.getRuleContext(i, FilterContext);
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
        return ExpressionParser.RULE_selection;
    }
}


export class NamesContext extends antlr.ParserRuleContext {
    public constructor(parent: antlr.ParserRuleContext | null, invokingState: number) {
        super(parent, invokingState);
    }
    public STRING(): antlr.TerminalNode[];
    public STRING(i: number): antlr.TerminalNode | null;
    public STRING(i?: number): antlr.TerminalNode | null | antlr.TerminalNode[] {
    	if (i === undefined) {
    		return this.getTokens(ExpressionParser.STRING);
    	} else {
    		return this.getToken(ExpressionParser.STRING, i);
    	}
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
        return ExpressionParser.RULE_names;
    }
}


export class FilterContext extends antlr.ParserRuleContext {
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
    public ASSIGN(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.ASSIGN, 0);
    }
    public value(): ValueContext | null {
        return this.getRuleContext(0, ValueContext);
    }
    public NE(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.NE, 0);
    }
    public number(): NumberContext | null {
        return this.getRuleContext(0, NumberContext);
    }
    public IN(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.IN, 0);
    }
    public values(): ValuesContext | null {
        return this.getRuleContext(0, ValuesContext);
    }
    public NOT(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.NOT, 0);
    }
    public LIKE(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.LIKE, 0);
    }
    public DOT(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.DOT, 0);
    }
    public LT(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.LT, 0);
    }
    public LE(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.LE, 0);
    }
    public GT(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.GT, 0);
    }
    public GE(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.GE, 0);
    }
    public override get ruleIndex(): number {
        return ExpressionParser.RULE_filter;
    }
}


export class ValuesContext extends antlr.ParserRuleContext {
    public constructor(parent: antlr.ParserRuleContext | null, invokingState: number) {
        super(parent, invokingState);
    }
    public LPAR(): antlr.TerminalNode {
        return this.getToken(ExpressionParser.LPAR, 0)!;
    }
    public value(): ValueContext[];
    public value(i: number): ValueContext | null;
    public value(i?: number): ValueContext[] | ValueContext | null {
        if (i === undefined) {
            return this.getRuleContexts(ValueContext);
        }

        return this.getRuleContext(i, ValueContext);
    }
    public RPAR(): antlr.TerminalNode {
        return this.getToken(ExpressionParser.RPAR, 0)!;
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
        return ExpressionParser.RULE_values;
    }
}


export class NumberContext extends antlr.ParserRuleContext {
    public constructor(parent: antlr.ParserRuleContext | null, invokingState: number) {
        super(parent, invokingState);
    }
    public NUMBER(): antlr.TerminalNode {
        return this.getToken(ExpressionParser.NUMBER, 0)!;
    }
    public MINUS(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.MINUS, 0);
    }
    public override get ruleIndex(): number {
        return ExpressionParser.RULE_number;
    }
}


export class NameContext extends antlr.ParserRuleContext {
    public constructor(parent: antlr.ParserRuleContext | null, invokingState: number) {
        super(parent, invokingState);
    }
    public WORD(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.WORD, 0);
    }
    public IN(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.IN, 0);
    }
    public NOT(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.NOT, 0);
    }
    public LIKE(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.LIKE, 0);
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
    public IN(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.IN, 0);
    }
    public NOT(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.NOT, 0);
    }
    public LIKE(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.LIKE, 0);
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
