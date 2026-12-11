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
    public static readonly AND = 4;
    public static readonly OR = 5;
    public static readonly OVER = 6;
    public static readonly EQ = 7;
    public static readonly NE = 8;
    public static readonly LE = 9;
    public static readonly GE = 10;
    public static readonly GT = 11;
    public static readonly LT = 12;
    public static readonly ASSIGN = 13;
    public static readonly PLUS = 14;
    public static readonly MINUS = 15;
    public static readonly STAR = 16;
    public static readonly SLASH = 17;
    public static readonly LPAR = 18;
    public static readonly RPAR = 19;
    public static readonly LSQB = 20;
    public static readonly RSQB = 21;
    public static readonly COMMA = 22;
    public static readonly DOT = 23;
    public static readonly NUMBER = 24;
    public static readonly WORD = 25;
    public static readonly STRING = 26;
    public static readonly OPEN_STRING = 27;
    public static readonly WS = 28;
    public static readonly UNREADABLE = 29;
    public static readonly RULE_constraint = 0;
    public static readonly RULE_expression = 1;
    public static readonly RULE_term = 2;
    public static readonly RULE_factor = 3;
    public static readonly RULE_arguments = 4;
    public static readonly RULE_argument = 5;
    public static readonly RULE_window = 6;
    public static readonly RULE_condition = 7;
    public static readonly RULE_conjunction = 8;
    public static readonly RULE_inversion = 9;
    public static readonly RULE_comparison = 10;
    public static readonly RULE_comparator = 11;
    public static readonly RULE_reference = 12;
    public static readonly RULE_selection = 13;
    public static readonly RULE_names = 14;
    public static readonly RULE_filter = 15;
    public static readonly RULE_values = 16;
    public static readonly RULE_number = 17;
    public static readonly RULE_head = 18;
    public static readonly RULE_name = 19;
    public static readonly RULE_value = 20;
    public static readonly RULE_sense = 21;

    public static readonly literalNames = [
        null, "'in'", "'not'", "'like'", "'and'", "'or'", "'over'", "'=='", 
        "'!='", "'<='", "'>='", "'>'", "'<'", "'='", "'+'", "'-'", "'*'", 
        "'/'", "'('", "')'", "'['", "']'", "','", "'.'"
    ];

    public static readonly symbolicNames = [
        null, "IN", "NOT", "LIKE", "AND", "OR", "OVER", "EQ", "NE", "LE", 
        "GE", "GT", "LT", "ASSIGN", "PLUS", "MINUS", "STAR", "SLASH", "LPAR", 
        "RPAR", "LSQB", "RSQB", "COMMA", "DOT", "NUMBER", "WORD", "STRING", 
        "OPEN_STRING", "WS", "UNREADABLE"
    ];
    public static readonly ruleNames = [
        "constraint", "expression", "term", "factor", "arguments", "argument", 
        "window", "condition", "conjunction", "inversion", "comparison", 
        "comparator", "reference", "selection", "names", "filter", "values", 
        "number", "head", "name", "value", "sense",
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
            this.state = 44;
            this.expression();
            this.state = 45;
            this.sense();
            this.state = 46;
            this.expression();
            this.state = 47;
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
            this.state = 49;
            this.term();
            this.state = 54;
            this.errorHandler.sync(this);
            _la = this.tokenStream.LA(1);
            while (_la === 14 || _la === 15) {
                {
                {
                this.state = 50;
                _la = this.tokenStream.LA(1);
                if(!(_la === 14 || _la === 15)) {
                this.errorHandler.recoverInline(this);
                }
                else {
                    this.errorHandler.reportMatch(this);
                    this.consume();
                }
                this.state = 51;
                this.term();
                }
                }
                this.state = 56;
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
            this.state = 57;
            this.factor();
            this.state = 62;
            this.errorHandler.sync(this);
            _la = this.tokenStream.LA(1);
            while (_la === 16 || _la === 17) {
                {
                {
                this.state = 58;
                _la = this.tokenStream.LA(1);
                if(!(_la === 16 || _la === 17)) {
                this.errorHandler.recoverInline(this);
                }
                else {
                    this.errorHandler.reportMatch(this);
                    this.consume();
                }
                this.state = 59;
                this.factor();
                }
                }
                this.state = 64;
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
            this.state = 77;
            this.errorHandler.sync(this);
            switch (this.tokenStream.LA(1)) {
            case ExpressionParser.MINUS:
                this.enterOuterAlt(localContext, 1);
                {
                this.state = 65;
                this.match(ExpressionParser.MINUS);
                this.state = 66;
                this.factor();
                }
                break;
            case ExpressionParser.NUMBER:
                this.enterOuterAlt(localContext, 2);
                {
                this.state = 67;
                this.match(ExpressionParser.NUMBER);
                }
                break;
            case ExpressionParser.LPAR:
                this.enterOuterAlt(localContext, 3);
                {
                this.state = 68;
                this.match(ExpressionParser.LPAR);
                this.state = 69;
                this.condition();
                this.state = 70;
                this.match(ExpressionParser.RPAR);
                }
                break;
            case ExpressionParser.IN:
            case ExpressionParser.LIKE:
            case ExpressionParser.AND:
            case ExpressionParser.OR:
            case ExpressionParser.WORD:
                this.enterOuterAlt(localContext, 4);
                {
                this.state = 72;
                this.head();
                this.state = 75;
                this.errorHandler.sync(this);
                switch (this.tokenStream.LA(1)) {
                case ExpressionParser.LPAR:
                    {
                    this.state = 73;
                    this.arguments();
                    }
                    break;
                case ExpressionParser.EOF:
                case ExpressionParser.AND:
                case ExpressionParser.OR:
                case ExpressionParser.EQ:
                case ExpressionParser.NE:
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
                    this.state = 74;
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
            this.state = 79;
            this.match(ExpressionParser.LPAR);
            this.state = 88;
            this.errorHandler.sync(this);
            _la = this.tokenStream.LA(1);
            if ((((_la) & ~0x1F) === 0 && ((1 << _la) & 50626686) !== 0)) {
                {
                this.state = 80;
                this.argument();
                this.state = 85;
                this.errorHandler.sync(this);
                _la = this.tokenStream.LA(1);
                while (_la === 22) {
                    {
                    {
                    this.state = 81;
                    this.match(ExpressionParser.COMMA);
                    this.state = 82;
                    this.argument();
                    }
                    }
                    this.state = 87;
                    this.errorHandler.sync(this);
                    _la = this.tokenStream.LA(1);
                }
                }
            }

            this.state = 90;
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
            this.state = 96;
            this.errorHandler.sync(this);
            switch (this.tokenStream.LA(1)) {
            case ExpressionParser.OVER:
                this.enterOuterAlt(localContext, 1);
                {
                this.state = 92;
                this.match(ExpressionParser.OVER);
                this.state = 93;
                this.match(ExpressionParser.ASSIGN);
                this.state = 94;
                this.window();
                }
                break;
            case ExpressionParser.IN:
            case ExpressionParser.NOT:
            case ExpressionParser.LIKE:
            case ExpressionParser.AND:
            case ExpressionParser.OR:
            case ExpressionParser.MINUS:
            case ExpressionParser.LPAR:
            case ExpressionParser.NUMBER:
            case ExpressionParser.WORD:
                this.enterOuterAlt(localContext, 2);
                {
                this.state = 95;
                this.condition();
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
    public window(): WindowContext {
        let localContext = new WindowContext(this.context, this.state);
        this.enterRule(localContext, 12, ExpressionParser.RULE_window);
        let _la: number;
        try {
            this.enterOuterAlt(localContext, 1);
            {
            this.state = 98;
            this.name();
            this.state = 102;
            this.errorHandler.sync(this);
            _la = this.tokenStream.LA(1);
            if (_la === 18) {
                {
                this.state = 99;
                this.match(ExpressionParser.LPAR);
                this.state = 100;
                this.match(ExpressionParser.NUMBER);
                this.state = 101;
                this.match(ExpressionParser.RPAR);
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
    public condition(): ConditionContext {
        let localContext = new ConditionContext(this.context, this.state);
        this.enterRule(localContext, 14, ExpressionParser.RULE_condition);
        let _la: number;
        try {
            this.enterOuterAlt(localContext, 1);
            {
            this.state = 104;
            this.conjunction();
            this.state = 109;
            this.errorHandler.sync(this);
            _la = this.tokenStream.LA(1);
            while (_la === 5) {
                {
                {
                this.state = 105;
                this.match(ExpressionParser.OR);
                this.state = 106;
                this.conjunction();
                }
                }
                this.state = 111;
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
    public conjunction(): ConjunctionContext {
        let localContext = new ConjunctionContext(this.context, this.state);
        this.enterRule(localContext, 16, ExpressionParser.RULE_conjunction);
        let _la: number;
        try {
            this.enterOuterAlt(localContext, 1);
            {
            this.state = 112;
            this.inversion();
            this.state = 117;
            this.errorHandler.sync(this);
            _la = this.tokenStream.LA(1);
            while (_la === 4) {
                {
                {
                this.state = 113;
                this.match(ExpressionParser.AND);
                this.state = 114;
                this.inversion();
                }
                }
                this.state = 119;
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
    public inversion(): InversionContext {
        let localContext = new InversionContext(this.context, this.state);
        this.enterRule(localContext, 18, ExpressionParser.RULE_inversion);
        try {
            this.state = 123;
            this.errorHandler.sync(this);
            switch (this.tokenStream.LA(1)) {
            case ExpressionParser.NOT:
                this.enterOuterAlt(localContext, 1);
                {
                this.state = 120;
                this.match(ExpressionParser.NOT);
                this.state = 121;
                this.inversion();
                }
                break;
            case ExpressionParser.IN:
            case ExpressionParser.LIKE:
            case ExpressionParser.AND:
            case ExpressionParser.OR:
            case ExpressionParser.MINUS:
            case ExpressionParser.LPAR:
            case ExpressionParser.NUMBER:
            case ExpressionParser.WORD:
                this.enterOuterAlt(localContext, 2);
                {
                this.state = 122;
                this.comparison();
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
    public comparison(): ComparisonContext {
        let localContext = new ComparisonContext(this.context, this.state);
        this.enterRule(localContext, 20, ExpressionParser.RULE_comparison);
        let _la: number;
        try {
            this.enterOuterAlt(localContext, 1);
            {
            this.state = 125;
            this.expression();
            this.state = 129;
            this.errorHandler.sync(this);
            _la = this.tokenStream.LA(1);
            if ((((_la) & ~0x1F) === 0 && ((1 << _la) & 16256) !== 0)) {
                {
                this.state = 126;
                this.comparator();
                this.state = 127;
                this.expression();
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
    public comparator(): ComparatorContext {
        let localContext = new ComparatorContext(this.context, this.state);
        this.enterRule(localContext, 22, ExpressionParser.RULE_comparator);
        let _la: number;
        try {
            this.enterOuterAlt(localContext, 1);
            {
            this.state = 131;
            _la = this.tokenStream.LA(1);
            if(!((((_la) & ~0x1F) === 0 && ((1 << _la) & 16256) !== 0))) {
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
    public reference(): ReferenceContext {
        let localContext = new ReferenceContext(this.context, this.state);
        this.enterRule(localContext, 24, ExpressionParser.RULE_reference);
        let _la: number;
        try {
            this.enterOuterAlt(localContext, 1);
            {
            this.state = 134;
            this.errorHandler.sync(this);
            _la = this.tokenStream.LA(1);
            if (_la === 20) {
                {
                this.state = 133;
                this.selection();
                }
            }

            this.state = 142;
            this.errorHandler.sync(this);
            _la = this.tokenStream.LA(1);
            if (_la === 23) {
                {
                this.state = 136;
                this.match(ExpressionParser.DOT);
                this.state = 137;
                this.name();
                this.state = 140;
                this.errorHandler.sync(this);
                _la = this.tokenStream.LA(1);
                if (_la === 23) {
                    {
                    this.state = 138;
                    this.match(ExpressionParser.DOT);
                    this.state = 139;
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
        this.enterRule(localContext, 26, ExpressionParser.RULE_selection);
        let _la: number;
        try {
            this.enterOuterAlt(localContext, 1);
            {
            this.state = 144;
            this.match(ExpressionParser.LSQB);
            this.state = 154;
            this.errorHandler.sync(this);
            switch (this.tokenStream.LA(1)) {
            case ExpressionParser.STRING:
                {
                this.state = 145;
                this.names();
                }
                break;
            case ExpressionParser.IN:
            case ExpressionParser.NOT:
            case ExpressionParser.LIKE:
            case ExpressionParser.AND:
            case ExpressionParser.OR:
            case ExpressionParser.WORD:
                {
                this.state = 146;
                this.filter();
                this.state = 151;
                this.errorHandler.sync(this);
                _la = this.tokenStream.LA(1);
                while (_la === 22) {
                    {
                    {
                    this.state = 147;
                    this.match(ExpressionParser.COMMA);
                    this.state = 148;
                    this.filter();
                    }
                    }
                    this.state = 153;
                    this.errorHandler.sync(this);
                    _la = this.tokenStream.LA(1);
                }
                }
                break;
            default:
                throw new antlr.NoViableAltException(this);
            }
            this.state = 156;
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
        this.enterRule(localContext, 28, ExpressionParser.RULE_names);
        let _la: number;
        try {
            this.enterOuterAlt(localContext, 1);
            {
            this.state = 158;
            this.match(ExpressionParser.STRING);
            this.state = 163;
            this.errorHandler.sync(this);
            _la = this.tokenStream.LA(1);
            while (_la === 22) {
                {
                {
                this.state = 159;
                this.match(ExpressionParser.COMMA);
                this.state = 160;
                this.match(ExpressionParser.STRING);
                }
                }
                this.state = 165;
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
        this.enterRule(localContext, 30, ExpressionParser.RULE_filter);
        let _la: number;
        try {
            this.enterOuterAlt(localContext, 1);
            {
            this.state = 166;
            this.name();
            this.state = 169;
            this.errorHandler.sync(this);
            _la = this.tokenStream.LA(1);
            if (_la === 23) {
                {
                this.state = 167;
                this.match(ExpressionParser.DOT);
                this.state = 168;
                this.name();
                }
            }

            this.state = 184;
            this.errorHandler.sync(this);
            switch (this.tokenStream.LA(1)) {
            case ExpressionParser.ASSIGN:
                {
                this.state = 171;
                this.match(ExpressionParser.ASSIGN);
                this.state = 172;
                this.value();
                }
                break;
            case ExpressionParser.NE:
                {
                this.state = 173;
                this.match(ExpressionParser.NE);
                this.state = 174;
                this.value();
                }
                break;
            case ExpressionParser.LE:
            case ExpressionParser.GE:
            case ExpressionParser.GT:
            case ExpressionParser.LT:
                {
                this.state = 175;
                _la = this.tokenStream.LA(1);
                if(!((((_la) & ~0x1F) === 0 && ((1 << _la) & 7680) !== 0))) {
                this.errorHandler.recoverInline(this);
                }
                else {
                    this.errorHandler.reportMatch(this);
                    this.consume();
                }
                this.state = 176;
                this.number_();
                }
                break;
            case ExpressionParser.IN:
                {
                this.state = 177;
                this.match(ExpressionParser.IN);
                this.state = 178;
                this.values();
                }
                break;
            case ExpressionParser.NOT:
                {
                this.state = 179;
                this.match(ExpressionParser.NOT);
                this.state = 180;
                this.match(ExpressionParser.IN);
                this.state = 181;
                this.values();
                }
                break;
            case ExpressionParser.LIKE:
                {
                this.state = 182;
                this.match(ExpressionParser.LIKE);
                this.state = 183;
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
        this.enterRule(localContext, 32, ExpressionParser.RULE_values);
        let _la: number;
        try {
            this.enterOuterAlt(localContext, 1);
            {
            this.state = 186;
            this.match(ExpressionParser.LPAR);
            this.state = 187;
            this.value();
            this.state = 192;
            this.errorHandler.sync(this);
            _la = this.tokenStream.LA(1);
            while (_la === 22) {
                {
                {
                this.state = 188;
                this.match(ExpressionParser.COMMA);
                this.state = 189;
                this.value();
                }
                }
                this.state = 194;
                this.errorHandler.sync(this);
                _la = this.tokenStream.LA(1);
            }
            this.state = 195;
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
        this.enterRule(localContext, 34, ExpressionParser.RULE_number);
        let _la: number;
        try {
            this.enterOuterAlt(localContext, 1);
            {
            this.state = 198;
            this.errorHandler.sync(this);
            _la = this.tokenStream.LA(1);
            if (_la === 15) {
                {
                this.state = 197;
                this.match(ExpressionParser.MINUS);
                }
            }

            this.state = 200;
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
    public head(): HeadContext {
        let localContext = new HeadContext(this.context, this.state);
        this.enterRule(localContext, 36, ExpressionParser.RULE_head);
        let _la: number;
        try {
            this.enterOuterAlt(localContext, 1);
            {
            this.state = 202;
            _la = this.tokenStream.LA(1);
            if(!((((_la) & ~0x1F) === 0 && ((1 << _la) & 33554490) !== 0))) {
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
    public name(): NameContext {
        let localContext = new NameContext(this.context, this.state);
        this.enterRule(localContext, 38, ExpressionParser.RULE_name);
        let _la: number;
        try {
            this.enterOuterAlt(localContext, 1);
            {
            this.state = 204;
            _la = this.tokenStream.LA(1);
            if(!((((_la) & ~0x1F) === 0 && ((1 << _la) & 33554494) !== 0))) {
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
        this.enterRule(localContext, 40, ExpressionParser.RULE_value);
        let _la: number;
        try {
            this.enterOuterAlt(localContext, 1);
            {
            this.state = 206;
            _la = this.tokenStream.LA(1);
            if(!((((_la) & ~0x1F) === 0 && ((1 << _la) & 117440574) !== 0))) {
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
        this.enterRule(localContext, 42, ExpressionParser.RULE_sense);
        let _la: number;
        try {
            this.enterOuterAlt(localContext, 1);
            {
            this.state = 208;
            _la = this.tokenStream.LA(1);
            if(!((((_la) & ~0x1F) === 0 && ((1 << _la) & 16000) !== 0))) {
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
        4,1,29,211,2,0,7,0,2,1,7,1,2,2,7,2,2,3,7,3,2,4,7,4,2,5,7,5,2,6,7,
        6,2,7,7,7,2,8,7,8,2,9,7,9,2,10,7,10,2,11,7,11,2,12,7,12,2,13,7,13,
        2,14,7,14,2,15,7,15,2,16,7,16,2,17,7,17,2,18,7,18,2,19,7,19,2,20,
        7,20,2,21,7,21,1,0,1,0,1,0,1,0,1,0,1,1,1,1,1,1,5,1,53,8,1,10,1,12,
        1,56,9,1,1,2,1,2,1,2,5,2,61,8,2,10,2,12,2,64,9,2,1,3,1,3,1,3,1,3,
        1,3,1,3,1,3,1,3,1,3,1,3,3,3,76,8,3,3,3,78,8,3,1,4,1,4,1,4,1,4,5,
        4,84,8,4,10,4,12,4,87,9,4,3,4,89,8,4,1,4,1,4,1,5,1,5,1,5,1,5,3,5,
        97,8,5,1,6,1,6,1,6,1,6,3,6,103,8,6,1,7,1,7,1,7,5,7,108,8,7,10,7,
        12,7,111,9,7,1,8,1,8,1,8,5,8,116,8,8,10,8,12,8,119,9,8,1,9,1,9,1,
        9,3,9,124,8,9,1,10,1,10,1,10,1,10,3,10,130,8,10,1,11,1,11,1,12,3,
        12,135,8,12,1,12,1,12,1,12,1,12,3,12,141,8,12,3,12,143,8,12,1,13,
        1,13,1,13,1,13,1,13,5,13,150,8,13,10,13,12,13,153,9,13,3,13,155,
        8,13,1,13,1,13,1,14,1,14,1,14,5,14,162,8,14,10,14,12,14,165,9,14,
        1,15,1,15,1,15,3,15,170,8,15,1,15,1,15,1,15,1,15,1,15,1,15,1,15,
        1,15,1,15,1,15,1,15,1,15,1,15,3,15,185,8,15,1,16,1,16,1,16,1,16,
        5,16,191,8,16,10,16,12,16,194,9,16,1,16,1,16,1,17,3,17,199,8,17,
        1,17,1,17,1,18,1,18,1,19,1,19,1,20,1,20,1,21,1,21,1,21,0,0,22,0,
        2,4,6,8,10,12,14,16,18,20,22,24,26,28,30,32,34,36,38,40,42,0,8,1,
        0,14,15,1,0,16,17,1,0,7,13,1,0,9,12,3,0,1,1,3,5,25,25,2,0,1,5,25,
        25,2,0,1,5,24,26,2,0,7,7,9,13,216,0,44,1,0,0,0,2,49,1,0,0,0,4,57,
        1,0,0,0,6,77,1,0,0,0,8,79,1,0,0,0,10,96,1,0,0,0,12,98,1,0,0,0,14,
        104,1,0,0,0,16,112,1,0,0,0,18,123,1,0,0,0,20,125,1,0,0,0,22,131,
        1,0,0,0,24,134,1,0,0,0,26,144,1,0,0,0,28,158,1,0,0,0,30,166,1,0,
        0,0,32,186,1,0,0,0,34,198,1,0,0,0,36,202,1,0,0,0,38,204,1,0,0,0,
        40,206,1,0,0,0,42,208,1,0,0,0,44,45,3,2,1,0,45,46,3,42,21,0,46,47,
        3,2,1,0,47,48,5,0,0,1,48,1,1,0,0,0,49,54,3,4,2,0,50,51,7,0,0,0,51,
        53,3,4,2,0,52,50,1,0,0,0,53,56,1,0,0,0,54,52,1,0,0,0,54,55,1,0,0,
        0,55,3,1,0,0,0,56,54,1,0,0,0,57,62,3,6,3,0,58,59,7,1,0,0,59,61,3,
        6,3,0,60,58,1,0,0,0,61,64,1,0,0,0,62,60,1,0,0,0,62,63,1,0,0,0,63,
        5,1,0,0,0,64,62,1,0,0,0,65,66,5,15,0,0,66,78,3,6,3,0,67,78,5,24,
        0,0,68,69,5,18,0,0,69,70,3,14,7,0,70,71,5,19,0,0,71,78,1,0,0,0,72,
        75,3,36,18,0,73,76,3,8,4,0,74,76,3,24,12,0,75,73,1,0,0,0,75,74,1,
        0,0,0,76,78,1,0,0,0,77,65,1,0,0,0,77,67,1,0,0,0,77,68,1,0,0,0,77,
        72,1,0,0,0,78,7,1,0,0,0,79,88,5,18,0,0,80,85,3,10,5,0,81,82,5,22,
        0,0,82,84,3,10,5,0,83,81,1,0,0,0,84,87,1,0,0,0,85,83,1,0,0,0,85,
        86,1,0,0,0,86,89,1,0,0,0,87,85,1,0,0,0,88,80,1,0,0,0,88,89,1,0,0,
        0,89,90,1,0,0,0,90,91,5,19,0,0,91,9,1,0,0,0,92,93,5,6,0,0,93,94,
        5,13,0,0,94,97,3,12,6,0,95,97,3,14,7,0,96,92,1,0,0,0,96,95,1,0,0,
        0,97,11,1,0,0,0,98,102,3,38,19,0,99,100,5,18,0,0,100,101,5,24,0,
        0,101,103,5,19,0,0,102,99,1,0,0,0,102,103,1,0,0,0,103,13,1,0,0,0,
        104,109,3,16,8,0,105,106,5,5,0,0,106,108,3,16,8,0,107,105,1,0,0,
        0,108,111,1,0,0,0,109,107,1,0,0,0,109,110,1,0,0,0,110,15,1,0,0,0,
        111,109,1,0,0,0,112,117,3,18,9,0,113,114,5,4,0,0,114,116,3,18,9,
        0,115,113,1,0,0,0,116,119,1,0,0,0,117,115,1,0,0,0,117,118,1,0,0,
        0,118,17,1,0,0,0,119,117,1,0,0,0,120,121,5,2,0,0,121,124,3,18,9,
        0,122,124,3,20,10,0,123,120,1,0,0,0,123,122,1,0,0,0,124,19,1,0,0,
        0,125,129,3,2,1,0,126,127,3,22,11,0,127,128,3,2,1,0,128,130,1,0,
        0,0,129,126,1,0,0,0,129,130,1,0,0,0,130,21,1,0,0,0,131,132,7,2,0,
        0,132,23,1,0,0,0,133,135,3,26,13,0,134,133,1,0,0,0,134,135,1,0,0,
        0,135,142,1,0,0,0,136,137,5,23,0,0,137,140,3,38,19,0,138,139,5,23,
        0,0,139,141,3,38,19,0,140,138,1,0,0,0,140,141,1,0,0,0,141,143,1,
        0,0,0,142,136,1,0,0,0,142,143,1,0,0,0,143,25,1,0,0,0,144,154,5,20,
        0,0,145,155,3,28,14,0,146,151,3,30,15,0,147,148,5,22,0,0,148,150,
        3,30,15,0,149,147,1,0,0,0,150,153,1,0,0,0,151,149,1,0,0,0,151,152,
        1,0,0,0,152,155,1,0,0,0,153,151,1,0,0,0,154,145,1,0,0,0,154,146,
        1,0,0,0,155,156,1,0,0,0,156,157,5,21,0,0,157,27,1,0,0,0,158,163,
        5,26,0,0,159,160,5,22,0,0,160,162,5,26,0,0,161,159,1,0,0,0,162,165,
        1,0,0,0,163,161,1,0,0,0,163,164,1,0,0,0,164,29,1,0,0,0,165,163,1,
        0,0,0,166,169,3,38,19,0,167,168,5,23,0,0,168,170,3,38,19,0,169,167,
        1,0,0,0,169,170,1,0,0,0,170,184,1,0,0,0,171,172,5,13,0,0,172,185,
        3,40,20,0,173,174,5,8,0,0,174,185,3,40,20,0,175,176,7,3,0,0,176,
        185,3,34,17,0,177,178,5,1,0,0,178,185,3,32,16,0,179,180,5,2,0,0,
        180,181,5,1,0,0,181,185,3,32,16,0,182,183,5,3,0,0,183,185,3,40,20,
        0,184,171,1,0,0,0,184,173,1,0,0,0,184,175,1,0,0,0,184,177,1,0,0,
        0,184,179,1,0,0,0,184,182,1,0,0,0,185,31,1,0,0,0,186,187,5,18,0,
        0,187,192,3,40,20,0,188,189,5,22,0,0,189,191,3,40,20,0,190,188,1,
        0,0,0,191,194,1,0,0,0,192,190,1,0,0,0,192,193,1,0,0,0,193,195,1,
        0,0,0,194,192,1,0,0,0,195,196,5,19,0,0,196,33,1,0,0,0,197,199,5,
        15,0,0,198,197,1,0,0,0,198,199,1,0,0,0,199,200,1,0,0,0,200,201,5,
        24,0,0,201,35,1,0,0,0,202,203,7,4,0,0,203,37,1,0,0,0,204,205,7,5,
        0,0,205,39,1,0,0,0,206,207,7,6,0,0,207,41,1,0,0,0,208,209,7,7,0,
        0,209,43,1,0,0,0,22,54,62,75,77,85,88,96,102,109,117,123,129,134,
        140,142,151,154,163,169,184,192,198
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
    public condition(): ConditionContext | null {
        return this.getRuleContext(0, ConditionContext);
    }
    public RPAR(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.RPAR, 0);
    }
    public head(): HeadContext | null {
        return this.getRuleContext(0, HeadContext);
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
    public window(): WindowContext | null {
        return this.getRuleContext(0, WindowContext);
    }
    public condition(): ConditionContext | null {
        return this.getRuleContext(0, ConditionContext);
    }
    public override get ruleIndex(): number {
        return ExpressionParser.RULE_argument;
    }
}


export class WindowContext extends antlr.ParserRuleContext {
    public constructor(parent: antlr.ParserRuleContext | null, invokingState: number) {
        super(parent, invokingState);
    }
    public name(): NameContext {
        return this.getRuleContext(0, NameContext)!;
    }
    public LPAR(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.LPAR, 0);
    }
    public NUMBER(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.NUMBER, 0);
    }
    public RPAR(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.RPAR, 0);
    }
    public override get ruleIndex(): number {
        return ExpressionParser.RULE_window;
    }
}


export class ConditionContext extends antlr.ParserRuleContext {
    public constructor(parent: antlr.ParserRuleContext | null, invokingState: number) {
        super(parent, invokingState);
    }
    public conjunction(): ConjunctionContext[];
    public conjunction(i: number): ConjunctionContext | null;
    public conjunction(i?: number): ConjunctionContext[] | ConjunctionContext | null {
        if (i === undefined) {
            return this.getRuleContexts(ConjunctionContext);
        }

        return this.getRuleContext(i, ConjunctionContext);
    }
    public OR(): antlr.TerminalNode[];
    public OR(i: number): antlr.TerminalNode | null;
    public OR(i?: number): antlr.TerminalNode | null | antlr.TerminalNode[] {
    	if (i === undefined) {
    		return this.getTokens(ExpressionParser.OR);
    	} else {
    		return this.getToken(ExpressionParser.OR, i);
    	}
    }
    public override get ruleIndex(): number {
        return ExpressionParser.RULE_condition;
    }
}


export class ConjunctionContext extends antlr.ParserRuleContext {
    public constructor(parent: antlr.ParserRuleContext | null, invokingState: number) {
        super(parent, invokingState);
    }
    public inversion(): InversionContext[];
    public inversion(i: number): InversionContext | null;
    public inversion(i?: number): InversionContext[] | InversionContext | null {
        if (i === undefined) {
            return this.getRuleContexts(InversionContext);
        }

        return this.getRuleContext(i, InversionContext);
    }
    public AND(): antlr.TerminalNode[];
    public AND(i: number): antlr.TerminalNode | null;
    public AND(i?: number): antlr.TerminalNode | null | antlr.TerminalNode[] {
    	if (i === undefined) {
    		return this.getTokens(ExpressionParser.AND);
    	} else {
    		return this.getToken(ExpressionParser.AND, i);
    	}
    }
    public override get ruleIndex(): number {
        return ExpressionParser.RULE_conjunction;
    }
}


export class InversionContext extends antlr.ParserRuleContext {
    public constructor(parent: antlr.ParserRuleContext | null, invokingState: number) {
        super(parent, invokingState);
    }
    public NOT(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.NOT, 0);
    }
    public inversion(): InversionContext | null {
        return this.getRuleContext(0, InversionContext);
    }
    public comparison(): ComparisonContext | null {
        return this.getRuleContext(0, ComparisonContext);
    }
    public override get ruleIndex(): number {
        return ExpressionParser.RULE_inversion;
    }
}


export class ComparisonContext extends antlr.ParserRuleContext {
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
    public comparator(): ComparatorContext | null {
        return this.getRuleContext(0, ComparatorContext);
    }
    public override get ruleIndex(): number {
        return ExpressionParser.RULE_comparison;
    }
}


export class ComparatorContext extends antlr.ParserRuleContext {
    public constructor(parent: antlr.ParserRuleContext | null, invokingState: number) {
        super(parent, invokingState);
    }
    public EQ(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.EQ, 0);
    }
    public NE(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.NE, 0);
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
    public ASSIGN(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.ASSIGN, 0);
    }
    public override get ruleIndex(): number {
        return ExpressionParser.RULE_comparator;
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


export class HeadContext extends antlr.ParserRuleContext {
    public constructor(parent: antlr.ParserRuleContext | null, invokingState: number) {
        super(parent, invokingState);
    }
    public WORD(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.WORD, 0);
    }
    public IN(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.IN, 0);
    }
    public LIKE(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.LIKE, 0);
    }
    public AND(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.AND, 0);
    }
    public OR(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.OR, 0);
    }
    public override get ruleIndex(): number {
        return ExpressionParser.RULE_head;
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
    public AND(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.AND, 0);
    }
    public OR(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.OR, 0);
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
    public AND(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.AND, 0);
    }
    public OR(): antlr.TerminalNode | null {
        return this.getToken(ExpressionParser.OR, 0);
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
