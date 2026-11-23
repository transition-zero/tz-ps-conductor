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
    public static readonly RULE_condition = 6;
    public static readonly RULE_conjunction = 7;
    public static readonly RULE_inversion = 8;
    public static readonly RULE_comparison = 9;
    public static readonly RULE_comparator = 10;
    public static readonly RULE_reference = 11;
    public static readonly RULE_selection = 12;
    public static readonly RULE_names = 13;
    public static readonly RULE_filter = 14;
    public static readonly RULE_values = 15;
    public static readonly RULE_number = 16;
    public static readonly RULE_head = 17;
    public static readonly RULE_name = 18;
    public static readonly RULE_value = 19;
    public static readonly RULE_sense = 20;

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
        "condition", "conjunction", "inversion", "comparison", "comparator", 
        "reference", "selection", "names", "filter", "values", "number", 
        "head", "name", "value", "sense",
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
            this.state = 42;
            this.expression();
            this.state = 43;
            this.sense();
            this.state = 44;
            this.expression();
            this.state = 45;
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
            this.state = 47;
            this.term();
            this.state = 52;
            this.errorHandler.sync(this);
            _la = this.tokenStream.LA(1);
            while (_la === 14 || _la === 15) {
                {
                {
                this.state = 48;
                _la = this.tokenStream.LA(1);
                if(!(_la === 14 || _la === 15)) {
                this.errorHandler.recoverInline(this);
                }
                else {
                    this.errorHandler.reportMatch(this);
                    this.consume();
                }
                this.state = 49;
                this.term();
                }
                }
                this.state = 54;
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
            this.state = 55;
            this.factor();
            this.state = 60;
            this.errorHandler.sync(this);
            _la = this.tokenStream.LA(1);
            while (_la === 16 || _la === 17) {
                {
                {
                this.state = 56;
                _la = this.tokenStream.LA(1);
                if(!(_la === 16 || _la === 17)) {
                this.errorHandler.recoverInline(this);
                }
                else {
                    this.errorHandler.reportMatch(this);
                    this.consume();
                }
                this.state = 57;
                this.factor();
                }
                }
                this.state = 62;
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
            this.state = 75;
            this.errorHandler.sync(this);
            switch (this.tokenStream.LA(1)) {
            case ExpressionParser.MINUS:
                this.enterOuterAlt(localContext, 1);
                {
                this.state = 63;
                this.match(ExpressionParser.MINUS);
                this.state = 64;
                this.factor();
                }
                break;
            case ExpressionParser.NUMBER:
                this.enterOuterAlt(localContext, 2);
                {
                this.state = 65;
                this.match(ExpressionParser.NUMBER);
                }
                break;
            case ExpressionParser.LPAR:
                this.enterOuterAlt(localContext, 3);
                {
                this.state = 66;
                this.match(ExpressionParser.LPAR);
                this.state = 67;
                this.condition();
                this.state = 68;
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
                this.state = 70;
                this.head();
                this.state = 73;
                this.errorHandler.sync(this);
                switch (this.tokenStream.LA(1)) {
                case ExpressionParser.LPAR:
                    {
                    this.state = 71;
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
                    this.state = 72;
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
            this.state = 77;
            this.match(ExpressionParser.LPAR);
            this.state = 86;
            this.errorHandler.sync(this);
            _la = this.tokenStream.LA(1);
            if ((((_la) & ~0x1F) === 0 && ((1 << _la) & 50626686) !== 0)) {
                {
                this.state = 78;
                this.argument();
                this.state = 83;
                this.errorHandler.sync(this);
                _la = this.tokenStream.LA(1);
                while (_la === 22) {
                    {
                    {
                    this.state = 79;
                    this.match(ExpressionParser.COMMA);
                    this.state = 80;
                    this.argument();
                    }
                    }
                    this.state = 85;
                    this.errorHandler.sync(this);
                    _la = this.tokenStream.LA(1);
                }
                }
            }

            this.state = 88;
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
            this.state = 94;
            this.errorHandler.sync(this);
            switch (this.tokenStream.LA(1)) {
            case ExpressionParser.OVER:
                this.enterOuterAlt(localContext, 1);
                {
                this.state = 90;
                this.match(ExpressionParser.OVER);
                this.state = 91;
                this.match(ExpressionParser.ASSIGN);
                this.state = 92;
                this.name();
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
                this.state = 93;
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
    public condition(): ConditionContext {
        let localContext = new ConditionContext(this.context, this.state);
        this.enterRule(localContext, 12, ExpressionParser.RULE_condition);
        let _la: number;
        try {
            this.enterOuterAlt(localContext, 1);
            {
            this.state = 96;
            this.conjunction();
            this.state = 101;
            this.errorHandler.sync(this);
            _la = this.tokenStream.LA(1);
            while (_la === 5) {
                {
                {
                this.state = 97;
                this.match(ExpressionParser.OR);
                this.state = 98;
                this.conjunction();
                }
                }
                this.state = 103;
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
        this.enterRule(localContext, 14, ExpressionParser.RULE_conjunction);
        let _la: number;
        try {
            this.enterOuterAlt(localContext, 1);
            {
            this.state = 104;
            this.inversion();
            this.state = 109;
            this.errorHandler.sync(this);
            _la = this.tokenStream.LA(1);
            while (_la === 4) {
                {
                {
                this.state = 105;
                this.match(ExpressionParser.AND);
                this.state = 106;
                this.inversion();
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
    public inversion(): InversionContext {
        let localContext = new InversionContext(this.context, this.state);
        this.enterRule(localContext, 16, ExpressionParser.RULE_inversion);
        try {
            this.state = 115;
            this.errorHandler.sync(this);
            switch (this.tokenStream.LA(1)) {
            case ExpressionParser.NOT:
                this.enterOuterAlt(localContext, 1);
                {
                this.state = 112;
                this.match(ExpressionParser.NOT);
                this.state = 113;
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
                this.state = 114;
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
        this.enterRule(localContext, 18, ExpressionParser.RULE_comparison);
        let _la: number;
        try {
            this.enterOuterAlt(localContext, 1);
            {
            this.state = 117;
            this.expression();
            this.state = 121;
            this.errorHandler.sync(this);
            _la = this.tokenStream.LA(1);
            if ((((_la) & ~0x1F) === 0 && ((1 << _la) & 16256) !== 0)) {
                {
                this.state = 118;
                this.comparator();
                this.state = 119;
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
        this.enterRule(localContext, 20, ExpressionParser.RULE_comparator);
        let _la: number;
        try {
            this.enterOuterAlt(localContext, 1);
            {
            this.state = 123;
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
        this.enterRule(localContext, 22, ExpressionParser.RULE_reference);
        let _la: number;
        try {
            this.enterOuterAlt(localContext, 1);
            {
            this.state = 126;
            this.errorHandler.sync(this);
            _la = this.tokenStream.LA(1);
            if (_la === 20) {
                {
                this.state = 125;
                this.selection();
                }
            }

            this.state = 134;
            this.errorHandler.sync(this);
            _la = this.tokenStream.LA(1);
            if (_la === 23) {
                {
                this.state = 128;
                this.match(ExpressionParser.DOT);
                this.state = 129;
                this.name();
                this.state = 132;
                this.errorHandler.sync(this);
                _la = this.tokenStream.LA(1);
                if (_la === 23) {
                    {
                    this.state = 130;
                    this.match(ExpressionParser.DOT);
                    this.state = 131;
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
        this.enterRule(localContext, 24, ExpressionParser.RULE_selection);
        let _la: number;
        try {
            this.enterOuterAlt(localContext, 1);
            {
            this.state = 136;
            this.match(ExpressionParser.LSQB);
            this.state = 146;
            this.errorHandler.sync(this);
            switch (this.tokenStream.LA(1)) {
            case ExpressionParser.STRING:
                {
                this.state = 137;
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
                this.state = 138;
                this.filter();
                this.state = 143;
                this.errorHandler.sync(this);
                _la = this.tokenStream.LA(1);
                while (_la === 22) {
                    {
                    {
                    this.state = 139;
                    this.match(ExpressionParser.COMMA);
                    this.state = 140;
                    this.filter();
                    }
                    }
                    this.state = 145;
                    this.errorHandler.sync(this);
                    _la = this.tokenStream.LA(1);
                }
                }
                break;
            default:
                throw new antlr.NoViableAltException(this);
            }
            this.state = 148;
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
        this.enterRule(localContext, 26, ExpressionParser.RULE_names);
        let _la: number;
        try {
            this.enterOuterAlt(localContext, 1);
            {
            this.state = 150;
            this.match(ExpressionParser.STRING);
            this.state = 155;
            this.errorHandler.sync(this);
            _la = this.tokenStream.LA(1);
            while (_la === 22) {
                {
                {
                this.state = 151;
                this.match(ExpressionParser.COMMA);
                this.state = 152;
                this.match(ExpressionParser.STRING);
                }
                }
                this.state = 157;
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
        this.enterRule(localContext, 28, ExpressionParser.RULE_filter);
        let _la: number;
        try {
            this.enterOuterAlt(localContext, 1);
            {
            this.state = 158;
            this.name();
            this.state = 161;
            this.errorHandler.sync(this);
            _la = this.tokenStream.LA(1);
            if (_la === 23) {
                {
                this.state = 159;
                this.match(ExpressionParser.DOT);
                this.state = 160;
                this.name();
                }
            }

            this.state = 176;
            this.errorHandler.sync(this);
            switch (this.tokenStream.LA(1)) {
            case ExpressionParser.ASSIGN:
                {
                this.state = 163;
                this.match(ExpressionParser.ASSIGN);
                this.state = 164;
                this.value();
                }
                break;
            case ExpressionParser.NE:
                {
                this.state = 165;
                this.match(ExpressionParser.NE);
                this.state = 166;
                this.value();
                }
                break;
            case ExpressionParser.LE:
            case ExpressionParser.GE:
            case ExpressionParser.GT:
            case ExpressionParser.LT:
                {
                this.state = 167;
                _la = this.tokenStream.LA(1);
                if(!((((_la) & ~0x1F) === 0 && ((1 << _la) & 7680) !== 0))) {
                this.errorHandler.recoverInline(this);
                }
                else {
                    this.errorHandler.reportMatch(this);
                    this.consume();
                }
                this.state = 168;
                this.number_();
                }
                break;
            case ExpressionParser.IN:
                {
                this.state = 169;
                this.match(ExpressionParser.IN);
                this.state = 170;
                this.values();
                }
                break;
            case ExpressionParser.NOT:
                {
                this.state = 171;
                this.match(ExpressionParser.NOT);
                this.state = 172;
                this.match(ExpressionParser.IN);
                this.state = 173;
                this.values();
                }
                break;
            case ExpressionParser.LIKE:
                {
                this.state = 174;
                this.match(ExpressionParser.LIKE);
                this.state = 175;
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
        this.enterRule(localContext, 30, ExpressionParser.RULE_values);
        let _la: number;
        try {
            this.enterOuterAlt(localContext, 1);
            {
            this.state = 178;
            this.match(ExpressionParser.LPAR);
            this.state = 179;
            this.value();
            this.state = 184;
            this.errorHandler.sync(this);
            _la = this.tokenStream.LA(1);
            while (_la === 22) {
                {
                {
                this.state = 180;
                this.match(ExpressionParser.COMMA);
                this.state = 181;
                this.value();
                }
                }
                this.state = 186;
                this.errorHandler.sync(this);
                _la = this.tokenStream.LA(1);
            }
            this.state = 187;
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
        this.enterRule(localContext, 32, ExpressionParser.RULE_number);
        let _la: number;
        try {
            this.enterOuterAlt(localContext, 1);
            {
            this.state = 190;
            this.errorHandler.sync(this);
            _la = this.tokenStream.LA(1);
            if (_la === 15) {
                {
                this.state = 189;
                this.match(ExpressionParser.MINUS);
                }
            }

            this.state = 192;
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
        this.enterRule(localContext, 34, ExpressionParser.RULE_head);
        let _la: number;
        try {
            this.enterOuterAlt(localContext, 1);
            {
            this.state = 194;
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
        this.enterRule(localContext, 36, ExpressionParser.RULE_name);
        let _la: number;
        try {
            this.enterOuterAlt(localContext, 1);
            {
            this.state = 196;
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
        this.enterRule(localContext, 38, ExpressionParser.RULE_value);
        let _la: number;
        try {
            this.enterOuterAlt(localContext, 1);
            {
            this.state = 198;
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
        this.enterRule(localContext, 40, ExpressionParser.RULE_sense);
        let _la: number;
        try {
            this.enterOuterAlt(localContext, 1);
            {
            this.state = 200;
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
        4,1,29,203,2,0,7,0,2,1,7,1,2,2,7,2,2,3,7,3,2,4,7,4,2,5,7,5,2,6,7,
        6,2,7,7,7,2,8,7,8,2,9,7,9,2,10,7,10,2,11,7,11,2,12,7,12,2,13,7,13,
        2,14,7,14,2,15,7,15,2,16,7,16,2,17,7,17,2,18,7,18,2,19,7,19,2,20,
        7,20,1,0,1,0,1,0,1,0,1,0,1,1,1,1,1,1,5,1,51,8,1,10,1,12,1,54,9,1,
        1,2,1,2,1,2,5,2,59,8,2,10,2,12,2,62,9,2,1,3,1,3,1,3,1,3,1,3,1,3,
        1,3,1,3,1,3,1,3,3,3,74,8,3,3,3,76,8,3,1,4,1,4,1,4,1,4,5,4,82,8,4,
        10,4,12,4,85,9,4,3,4,87,8,4,1,4,1,4,1,5,1,5,1,5,1,5,3,5,95,8,5,1,
        6,1,6,1,6,5,6,100,8,6,10,6,12,6,103,9,6,1,7,1,7,1,7,5,7,108,8,7,
        10,7,12,7,111,9,7,1,8,1,8,1,8,3,8,116,8,8,1,9,1,9,1,9,1,9,3,9,122,
        8,9,1,10,1,10,1,11,3,11,127,8,11,1,11,1,11,1,11,1,11,3,11,133,8,
        11,3,11,135,8,11,1,12,1,12,1,12,1,12,1,12,5,12,142,8,12,10,12,12,
        12,145,9,12,3,12,147,8,12,1,12,1,12,1,13,1,13,1,13,5,13,154,8,13,
        10,13,12,13,157,9,13,1,14,1,14,1,14,3,14,162,8,14,1,14,1,14,1,14,
        1,14,1,14,1,14,1,14,1,14,1,14,1,14,1,14,1,14,1,14,3,14,177,8,14,
        1,15,1,15,1,15,1,15,5,15,183,8,15,10,15,12,15,186,9,15,1,15,1,15,
        1,16,3,16,191,8,16,1,16,1,16,1,17,1,17,1,18,1,18,1,19,1,19,1,20,
        1,20,1,20,0,0,21,0,2,4,6,8,10,12,14,16,18,20,22,24,26,28,30,32,34,
        36,38,40,0,8,1,0,14,15,1,0,16,17,1,0,7,13,1,0,9,12,3,0,1,1,3,5,25,
        25,2,0,1,5,25,25,2,0,1,5,24,26,2,0,7,7,9,13,208,0,42,1,0,0,0,2,47,
        1,0,0,0,4,55,1,0,0,0,6,75,1,0,0,0,8,77,1,0,0,0,10,94,1,0,0,0,12,
        96,1,0,0,0,14,104,1,0,0,0,16,115,1,0,0,0,18,117,1,0,0,0,20,123,1,
        0,0,0,22,126,1,0,0,0,24,136,1,0,0,0,26,150,1,0,0,0,28,158,1,0,0,
        0,30,178,1,0,0,0,32,190,1,0,0,0,34,194,1,0,0,0,36,196,1,0,0,0,38,
        198,1,0,0,0,40,200,1,0,0,0,42,43,3,2,1,0,43,44,3,40,20,0,44,45,3,
        2,1,0,45,46,5,0,0,1,46,1,1,0,0,0,47,52,3,4,2,0,48,49,7,0,0,0,49,
        51,3,4,2,0,50,48,1,0,0,0,51,54,1,0,0,0,52,50,1,0,0,0,52,53,1,0,0,
        0,53,3,1,0,0,0,54,52,1,0,0,0,55,60,3,6,3,0,56,57,7,1,0,0,57,59,3,
        6,3,0,58,56,1,0,0,0,59,62,1,0,0,0,60,58,1,0,0,0,60,61,1,0,0,0,61,
        5,1,0,0,0,62,60,1,0,0,0,63,64,5,15,0,0,64,76,3,6,3,0,65,76,5,24,
        0,0,66,67,5,18,0,0,67,68,3,12,6,0,68,69,5,19,0,0,69,76,1,0,0,0,70,
        73,3,34,17,0,71,74,3,8,4,0,72,74,3,22,11,0,73,71,1,0,0,0,73,72,1,
        0,0,0,74,76,1,0,0,0,75,63,1,0,0,0,75,65,1,0,0,0,75,66,1,0,0,0,75,
        70,1,0,0,0,76,7,1,0,0,0,77,86,5,18,0,0,78,83,3,10,5,0,79,80,5,22,
        0,0,80,82,3,10,5,0,81,79,1,0,0,0,82,85,1,0,0,0,83,81,1,0,0,0,83,
        84,1,0,0,0,84,87,1,0,0,0,85,83,1,0,0,0,86,78,1,0,0,0,86,87,1,0,0,
        0,87,88,1,0,0,0,88,89,5,19,0,0,89,9,1,0,0,0,90,91,5,6,0,0,91,92,
        5,13,0,0,92,95,3,36,18,0,93,95,3,12,6,0,94,90,1,0,0,0,94,93,1,0,
        0,0,95,11,1,0,0,0,96,101,3,14,7,0,97,98,5,5,0,0,98,100,3,14,7,0,
        99,97,1,0,0,0,100,103,1,0,0,0,101,99,1,0,0,0,101,102,1,0,0,0,102,
        13,1,0,0,0,103,101,1,0,0,0,104,109,3,16,8,0,105,106,5,4,0,0,106,
        108,3,16,8,0,107,105,1,0,0,0,108,111,1,0,0,0,109,107,1,0,0,0,109,
        110,1,0,0,0,110,15,1,0,0,0,111,109,1,0,0,0,112,113,5,2,0,0,113,116,
        3,16,8,0,114,116,3,18,9,0,115,112,1,0,0,0,115,114,1,0,0,0,116,17,
        1,0,0,0,117,121,3,2,1,0,118,119,3,20,10,0,119,120,3,2,1,0,120,122,
        1,0,0,0,121,118,1,0,0,0,121,122,1,0,0,0,122,19,1,0,0,0,123,124,7,
        2,0,0,124,21,1,0,0,0,125,127,3,24,12,0,126,125,1,0,0,0,126,127,1,
        0,0,0,127,134,1,0,0,0,128,129,5,23,0,0,129,132,3,36,18,0,130,131,
        5,23,0,0,131,133,3,36,18,0,132,130,1,0,0,0,132,133,1,0,0,0,133,135,
        1,0,0,0,134,128,1,0,0,0,134,135,1,0,0,0,135,23,1,0,0,0,136,146,5,
        20,0,0,137,147,3,26,13,0,138,143,3,28,14,0,139,140,5,22,0,0,140,
        142,3,28,14,0,141,139,1,0,0,0,142,145,1,0,0,0,143,141,1,0,0,0,143,
        144,1,0,0,0,144,147,1,0,0,0,145,143,1,0,0,0,146,137,1,0,0,0,146,
        138,1,0,0,0,147,148,1,0,0,0,148,149,5,21,0,0,149,25,1,0,0,0,150,
        155,5,26,0,0,151,152,5,22,0,0,152,154,5,26,0,0,153,151,1,0,0,0,154,
        157,1,0,0,0,155,153,1,0,0,0,155,156,1,0,0,0,156,27,1,0,0,0,157,155,
        1,0,0,0,158,161,3,36,18,0,159,160,5,23,0,0,160,162,3,36,18,0,161,
        159,1,0,0,0,161,162,1,0,0,0,162,176,1,0,0,0,163,164,5,13,0,0,164,
        177,3,38,19,0,165,166,5,8,0,0,166,177,3,38,19,0,167,168,7,3,0,0,
        168,177,3,32,16,0,169,170,5,1,0,0,170,177,3,30,15,0,171,172,5,2,
        0,0,172,173,5,1,0,0,173,177,3,30,15,0,174,175,5,3,0,0,175,177,3,
        38,19,0,176,163,1,0,0,0,176,165,1,0,0,0,176,167,1,0,0,0,176,169,
        1,0,0,0,176,171,1,0,0,0,176,174,1,0,0,0,177,29,1,0,0,0,178,179,5,
        18,0,0,179,184,3,38,19,0,180,181,5,22,0,0,181,183,3,38,19,0,182,
        180,1,0,0,0,183,186,1,0,0,0,184,182,1,0,0,0,184,185,1,0,0,0,185,
        187,1,0,0,0,186,184,1,0,0,0,187,188,5,19,0,0,188,31,1,0,0,0,189,
        191,5,15,0,0,190,189,1,0,0,0,190,191,1,0,0,0,191,192,1,0,0,0,192,
        193,5,24,0,0,193,33,1,0,0,0,194,195,7,4,0,0,195,35,1,0,0,0,196,197,
        7,5,0,0,197,37,1,0,0,0,198,199,7,6,0,0,199,39,1,0,0,0,200,201,7,
        7,0,0,201,41,1,0,0,0,21,52,60,73,75,83,86,94,101,109,115,121,126,
        132,134,143,146,155,161,176,184,190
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
    public name(): NameContext | null {
        return this.getRuleContext(0, NameContext);
    }
    public condition(): ConditionContext | null {
        return this.getRuleContext(0, ConditionContext);
    }
    public override get ruleIndex(): number {
        return ExpressionParser.RULE_argument;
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
